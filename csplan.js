/* LeadMi: each C-store's coverage plan, in the labor module grid the GMs already know.
   A plan is positions across the top (Cashier 1, Cashier 2 / AGM, Kitchen, GM…) and the hours of the day down the side, from 5 AM, with how many people
   each position has on in each hour. Each store has one for Mon–Thu (alike at C-stores), Fri, Sat and Sun; all seven days are saved. Beside it, each hour shows how many people punches actually had on,
   an average of that weekday over the latest 6 full weeks, colored when it's off the plan by half a person or more.

   Where plans come from: the labor modules Directors keep. Rick's are one workbook per store ("PQS5.xlsx"); Vishal's is one workbook with a tab
   per store (PQS #1, Paradise Car Wash, Scarborough Travel Center…) and a Crew / AGM / GM summary right of TOTAL, which isn't read. A file that
   won't read says how. "Load Labor Module" in Settings → C-store coverage plans, or a drop on a store's plan box, reads them in the browser and
   saves the grid; a file's one day becomes all seven, and #12's "After 90 days" sheet is used over its "First 90 days". A tab whose store can't
   be told is picked from a list. Half a person in a box counts as one (the grid holds whole people), and the list says how many were rounded.
   "Weekend Hours" in the files have no hour, so they aren't on the grid. Stores with no file show "No plan yet". Everyone with the store sees it.

   Who changes what: admins for C-stores, and anyone an admin ticks in Settings → People & access (config/cs_limits), set how many hourly hours a
   week the store can have and load labor modules. The store's Director, District Manager and GM arrange people on the grids within that, on the
   store page; a plan over the limit can still be saved, and shows how far over it is. firestore.rules holds the same, and nobody else can change the limit.

   Hours and dollars: positions marked salaried (a GM who isn't hourly) are on the grid but not in "hourly hours", as in the labor modules. Labor dollars use
   the file's average pay rate and the manager's salary and benefits; those live apart in cs_plan_pay/{code}, which only admins with pay access can
   read, so nobody else can work out what one person earns. Nothing from the files is committed: they are read in the browser and saved to Firestore.

   Records: cs_plans/{code} { code, pos: [{ n: name, s: salaried }], days: { "0".."6": [one 24-digit string per position, midnight first] }, file, at, by,
                              cap: { h: hourly hours a week, at, by, byName } }
            cs_plan_pay/{code} { code, rate: average hourly pay, salary: manager's salary a month, benefits: tax and benefits a month, at, by }
   Punches: the store's hours by clock hour that turnover.js saves (shiftlead.js), so this adds no punch reads. */
(function (root) {
  "use strict";
  const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], WEEK = [1, 2, 3, 4, 5, 6, 0], ROWS = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 0, 1, 2, 3, 4], OFF = 0.5;
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf1 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }), usd = v => "$" + Math.round(v).toLocaleString("en-US");
  const num = iso => Math.round(Date.parse(iso + "T12:00:00Z") / 864e5 - 0.5), iso = n => new Date((n + 0.5) * 864e5).toISOString().slice(0, 10), add = (d, n) => iso(num(d) + n);
  const dowOf = d => new Date(d + "T12:00:00Z").getUTCDay(), today = () => new Date().getDay();
  // the plan's day tabs: Monday to Thursday run alike at C-stores (traffic and hours), Friday is busier, Saturday and Sunday lighter.
  // Saved plans keep all seven days; the Mon–Thu tab writes all four, so the week counts it four times.
  const GROUPS = [{ k: 1, days: [1, 2, 3, 4], n: "Mon–Thu" }, { k: 5, days: [5], n: "Fri" }, { k: 6, days: [6], n: "Sat" }, { k: 0, days: [0], n: "Sun" }];
  const grpOf = d => d >= 1 && d <= 4 ? 1 : d, grp = k => GROUPS.find(g => g.k === grpOf(k)), gName = k => grp(k).n;
  // a saved plan whose Monday to Thursday aren't the same (from before the tabs were grouped): nothing picks one for the GM
  const mixed = P => [2, 3, 4].some(k => JSON.stringify(P.days[k] || []) !== JSON.stringify(P.days[1] || []));
  const ap = h => `${h % 12 || 12}${h < 12 ? "am" : "pm"}`, label = h => `${ap(h)} – ${ap((h + 1) % 24)}`;
  const day = d => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

  /* ---------- reading a labor module workbook ---------- */
  // "05am - 6am", "12pm - 1pm" -> the hour it starts, or null
  const hourOf = v => { const m = String(v == null ? "" : v).match(/^\s*0?(\d{1,2})\s*(am|pm)/i); return m ? (+m[1] % 12) + (/pm/i.test(m[2]) ? 12 : 0) : null; };
  const clean = v => String(v == null ? "" : v).replace(/\s+/g, " ").trim();
  // a file's store: "PQS5.xlsx", "PQS 15", "HOPE  PQS # 5" -> "PQS05"
  // Vishal's workbook has a tab per store, titled "PQS #1", "Paradise Car Wash" (tab "PCW 1"), "Scarborough Travel Center", "Scarborough Car Wash"
  function codeOf(...names) {
    for (const n of names) { const t = String(n || ""), m = t.match(/PQS\s*#?\s*(\d{1,2})(?!\d)/i) || t.match(/^\s*P\s*(\d{1,2})(?!\d)[\s-]/); if (m) return "PQS" + m[1].padStart(2, "0");
      const w = t.match(/(?:\bPCW|paradise\s*car\s*wash)\s*#?\s*0*(\d{1,2})(?!\d)/i); if (w) return "PCW" + w[1].padStart(2, "0"); }
    for (const n of names) { const t = String(n || ""); if (/scarborough\s*car\s*wash/i.test(t)) return "SCW"; if (/scarborough\s*travel|^\s*scarborough\s*$/i.test(t)) return "STS"; }
    return "";
  }
  /* rows: one sheet as rows of cells (XLSX sheet_to_json header:1, raw values) -> { title, pos, grid: [position][24], rate, salary, benefits } or null.
     Columns are the positions between the hours and TOTAL; "Weekend Hours" and "Pay Rate" aren't positions. A GM is salaried unless the header says hourly. */
  function parse(rows) {
    const hi = rows.findIndex(r => (r || []).some(c => /cashier|kitchen|\bgm\b|agm/i.test(clean(c)))); if (hi < 0) return null;
    const H = rows[hi].map(clean), cols = [];
    const end = H.findIndex((h, j) => j && /^total/i.test(h));   // positions stop at TOTAL: Vishal's sheets have a Crew / AGM / GM summary to its right
    // a header merged across two columns (#2's "Stocking Cleaning/ weekend") leaves the second one blank: it takes the name on its left
    const used = j => rows.slice(hi + 1).some(R => R && hourOf(R[0]) != null && typeof R[j] === "number" && R[j] > 0);
    for (let j = 2; j < (end < 0 ? H.length : end); j++) if (!H[j] && H[j - 1] && used(j)) H[j] = H[j - 1];
    H.forEach((h, j) => { if (j && h && (end < 0 || j < end) && !/total|pay rate|^weekend/i.test(h)) cols.push({ j, n: h.replace(/\s*\/\s*$/, ""), s: /\bgm\b/i.test(h) && !/hourly/i.test(h) && !/cashier/i.test(h) }); });
    if (!cols.length) return null;
    const grid = cols.map(() => Array(24).fill(0)), half = []; let hours = 0;
    for (let k = hi + 1; k < rows.length; k++) {
      const R = rows[k] || [], h = hourOf(R[0]); if (h == null) continue; hours++;
      cols.forEach((c, i) => { const v = R[c.j]; if (typeof v === "number" && v > 0) { grid[i][h] = Math.min(9, Math.max(1, Math.round(v))); if (v % 1) half.push(c.n); } });
    }
    if (hours < 12) return null;
    const pay = H.findIndex(h => /pay rate/i.test(h)), at = re => { const R = rows.find(r => re.test(clean((r || [])[0]))); return R ? R.slice(1).find(v => typeof v === "number") : undefined; };
    let rate; if (pay >= 0) for (let k = hi + 1; k < rows.length && rate == null; k++) { const v = (rows[k] || [])[pay]; if (typeof v === "number" && v > 0 && v < 100) rate = v; }
    const keep = cols.map((c, i) => grid[i].some(Boolean) || !/clean|stock|weekend/i.test(c.n));   // empty "Cleaning stocking" columns are notes, not seats
    return { title: clean((rows[0] || [])[0]), pos: cols.filter((c, i) => keep[i]).map(c => ({ n: c.n, s: c.s })), grid: grid.filter((g, i) => keep[i]), rate, salary: at(/salary/i), benefits: at(/tax and benefits|benefits/i), half: half.length };
  }
  /* a workbook (XLSX) -> its plans, one per store. Rick's are one store a workbook ("PQS5.xlsx"); Vishal's is one workbook with a tab per store.
     A store with an "After 90 days" sheet uses it over its "First 90 days". A sheet whose store can't be told is kept with code "", for picking by hand.
     A workbook with one plan takes its store from the file name if its sheet doesn't say. */
  function fromBooks(X, wb, fileName) {
    const names = wb.SheetNames.slice().sort((a, b) => (/after/i.test(b) ? 1 : 0) - (/after/i.test(a) ? 1 : 0)), out = [], seen = new Set();
    for (const n of names) { if (wb.Workbook && wb.Workbook.Sheets) { const W = wb.Workbook.Sheets.find(x => x.name === n); if (W && W.Hidden) continue; }
      const p = parse(X.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: "" })); if (!p) continue;
      const code = codeOf(p.title, n); if (code && seen.has(code)) continue; if (code) seen.add(code);
      out.push(Object.assign(p, { code, sheet: n, file: fileName })); }
    if (out.length === 1 && !out[0].code) out[0].code = codeOf(fileName);
    if (out.length > 1 || (out[0] && !out[0].code)) out.forEach(p => { if (p.code && root.LMCStore && root.LMCStore.known && root.LMCStore.known() && !root.LMCStore.find(p.code)) p.code = ""; });
    return wb.SheetNames.map(n => out.find(p => p.sheet === n)).filter(Boolean);   // in the workbook's own tab order
  }
  const fromBook = (X, wb, fileName) => { const L = fromBooks(X, wb, fileName); return L.find(p => p.code) || L[0] || null; };

  /* ---------- the plan ---------- */
  const enc = g => g.map(v => String(Math.max(0, Math.min(9, v | 0)))).join(""), dec = s => Array.from({ length: 24 }, (_, h) => +(String(s || "")[h] || 0));
  const everyDay = grid => Object.fromEntries(WEEK.map(d => [String(d), grid.map(enc)]));
  const toPlan = d => d && d.pos ? { code: d.code, pos: d.pos, days: Object.fromEntries(WEEK.map(k => [k, (d.days && d.days[k] || []).map(dec)])), file: d.file || "", at: d.at || 0, byName: d.byName || "", cap: d.cap || null } : null;
  const toDoc = (P, extra) => Object.assign({ code: P.code, pos: P.pos.map(p => ({ n: String(p.n || "").slice(0, 40), s: !!p.s })), days: Object.fromEntries(WEEK.map(k => [String(k), (P.days[k] || []).map(enc)])), file: P.file || "", cap: P.cap || null }, extra);
  const weekOf = P => WEEK.reduce((t, k) => { const x = dayOf(P, k); t.hours += x.hours; t.hourly += x.hourly; return t; }, { hours: 0, hourly: 0 });
  /* the plan against its limit, salaried managers counted on both sides: the limit someone types (h, hourly hours) plus the plan's salaried hours
     (sal, which follow the manager hours in Settings, so 55 for Mon–Fri 10 and Sat 5), against every hour in the plan -> { h, sal, cap, plan, over },
     or null when no limit is set. A store whose plan has no salaried seat gets nothing added. */
  const vsCap = P => P && P.cap && P.cap.h > 0 ? (w => ({ h: P.cap.h, sal: w.hours - w.hourly, cap: P.cap.h + w.hours - w.hourly, plan: w.hours, over: w.hours - P.cap.h - (w.hours - w.hourly) }))(weekOf(P)) : null;
  const capOf = V => V.sal ? `${V.cap} (${V.h} hourly + the manager's ${V.sal})` : String(V.cap);
  // one day: people on in each hour (all positions), hours, and hourly hours (salaried left out)
  function dayOf(P, d) {
    const G = P.days[d] || [], per = Array.from({ length: 24 }, (_, h) => G.reduce((t, g) => t + (g[h] || 0), 0));
    return { per, hours: per.reduce((a, b) => a + b, 0), hourly: G.reduce((t, g, i) => t + (P.pos[i] && P.pos[i].s ? 0 : g.reduce((a, b) => a + b, 0)), 0) };
  }

  /* Salaried seats follow the manager hours in Settings → Stores (cstore.js, mgrHours): a labor module has one day, and that day's GM shift
     would otherwise land on all seven, Sunday too, though C-store managers are off on Sundays and work 5 hours on Saturday. On a day with fewer
     manager hours than the plan has, each salaried seat keeps the first that many hours of its shift (MGR_KEEP "start"); 0 empties it. Stores
     set to "around the clock" keep their plan as it is. Plans are fitted as they load and again as they save, so a file loaded later can't bring
     the hours back. */
  const MGR_KEEP = "start";
  const mgrOf = code => { const C = root.LMCStore; return C && C.mgrHours ? C.mgrHours(code) : null; };
  function fit(P, code) {
    const H = P && mgrOf(code || P.code); if (!H) return P;
    const out = Object.assign({}, P, { days: {} });
    WEEK.forEach(k => { out.days[k] = (P.days[k] || []).map((g, i) => {
      if (!(P.pos[i] && P.pos[i].s)) return g;
      const on = g.map((v, h) => v ? h : -1).filter(h => h >= 0), n = Math.max(0, Math.floor(+H[k] || 0)); if (on.length <= n) return g;
      const keep = new Set(MGR_KEEP === "end" ? on.slice(on.length - n) : on.slice(0, n));
      return g.map((v, h) => keep.has(h) ? v : 0);
    }); });
    return out;
  }
  function mgrWords(code) {   // "Salaried hours follow the manager hours in Settings: Mon–Fri 10, Sat 5, Sun off."
    const H = mgrOf(code); if (!H) return "";
    const w = H[1], same = [1, 2, 3, 4, 5].every(k => H[k] === w), hr = v => v > 0 ? String(v) : "off";
    const parts = same ? [`Mon–Fri ${hr(w)}`, `Sat ${hr(H[6])}`, `Sun ${hr(H[0])}`] : [1, 2, 3, 4, 5, 6, 0].map(k => `${DOW[k]} ${hr(H[k])}`);
    return `Salaried hours follow the manager hours in Settings → Stores: ${parts.join(", ")}.`;
  }

  /* ---------- loading ---------- */
  const PLAN = {}, PAY = {}, ASK = {};
  const S = () => typeof SESSION !== "undefined" ? SESSION || {} : {};
  const payOK = () => S().role === "admin" && typeof root.canSeePay === "function" && root.canSeePay();   // the plan's labor dollars stay with admins
  function load(code) {
    if (code in PLAN) return Promise.resolve(fit(PLAN[code], code));
    return (ASK[code] || (ASK[code] = FS.getDoc(FS.doc(FS.db, "cs_plans", code)).then(s => PLAN[code] = s.exists() ? toPlan(s.data()) : null).finally(() => { delete ASK[code]; }))).then(P => fit(P, code));
  }
  function loadPay(code) {
    if (!payOK()) return Promise.resolve(null);
    if (code in PAY) return Promise.resolve(PAY[code]);
    return FS.getDoc(FS.doc(FS.db, "cs_plan_pay", code)).then(s => PAY[code] = s.exists() ? s.data() : null).catch(() => PAY[code] = null);
  }
  // people punches had on, by weekday and clock hour, over the store's latest 6 full weeks -> { from, to, n, by: { dow: [24] } } or null
  function actual(code) {
    const L = root.LMShiftLead, r = L && L.raw ? L.raw(code) : null; if (!r || !r.days) return null;
    const W = L.weeks(r.from, r.to).filter(w => Object.keys(r.days).some(d => d >= w.from && d <= w.to)); if (!W.length) return null;
    const from = W[W.length - 1].from, to = W[0].to, by = Object.fromEntries(WEEK.map(d => [d, Array(24).fill(0)]));
    Object.entries(r.days).forEach(([d, D]) => Object.entries(D.h || {}).forEach(([x, c]) => {
      const cal = add(d, Math.floor(+x / 24)); if (cal < from || cal > to) return;
      by[dowOf(cal)][+x % 24] += (c[0] + c[1] + c[2]) / 60;
    }));
    WEEK.forEach(d => { by[d] = by[d].map(v => v / W.length); });
    return { from, to, n: W.length, by };
  }

  /* ---------- showing it ---------- */
  const SEL = {};   // the weekday each store's grid is showing
  const tone = (plan, had) => had == null ? "" : had < plan - OFF ? "lo" : had > plan + OFF ? "hi" : plan || had >= OFF ? "ok" : "";
  // Kitchen and deli are open only while someone is on them, so an empty hour there reads "Closed". Salaried seats are lighter: on the grid, not in hourly hours.
  const isKit = p => /kitchen|deli|cook/i.test(p.n), shade = p => isKit(p) ? "kit" : p.s ? "sal" : "";
  const cell = (v, p, open, attr) => { const shut = !v && isKit(p) && open; return `<td class="${v ? "on " + shade(p) : shut ? "shut" : ""}${attr ? " cell" : ""}"${attr || ""}>${v || (shut ? "Closed" : "")}</td>`; };   // open: someone is on at the store that hour
  /* Who usually works an hour on a day tab, from the same 6 full weeks of punches (turnover.js, csWho): names with how many of those days
     they were on, most often first. Punches don't say which position someone filled, so it shows on the Plan and Punches columns, not on a position's.
     Names only; the plan is on the store page, which only people who see that store's staff can open. */
  const WHO_MAX = 8;
  function whoTip(code, days, h) {
    const T = root.LMTurnover, W = T && T.who ? T.who(code) : null; if (!W || !W.by) return "";
    const n = {}; days.forEach(dw => String(((W.by[dw] || {})[h]) || "").split(",").filter(Boolean).forEach(x => { const [k, c] = x.split(":"); n[k] = (n[k] || 0) + +c; }));
    const L = Object.entries(n).filter(([k]) => W.names[k]).sort((a, b) => b[1] - a[1] || W.names[a[0]].localeCompare(W.names[b[0]]));
    const of = days.length * 6, unit = days.length > 1 ? "Mon–Thu days" : DOW[days[0]] + "s";
    const head = `Usually on ${label(h)}, ${unit}, ${day(W.from)} – ${day(W.to)}:`;
    if (!L.length) return `${head}\nNobody punched in this hour.`;
    return `${head}\n${L.slice(0, WHO_MAX).map(([k, c]) => `${W.names[k]}, ${c} of ${of}`).join("\n")}${L.length > WHO_MAX ? `\nand ${L.length - WHO_MAX} more` : ""}`;
  }
  /* The person picked on the store's board (staffing.js marks their tile .pick): the hours they usually work on the open day tab, from the
     same punches as whoTip, as a share of those days -> { name, by: { hour: share }, of, unit } or null. Their hours shade the time and Plan
     cells, darker for more often; not a position's column, since punches don't say which one they filled. Clicking them again clears it. */
  function picked(code, days) {
    const t = root.document && document.querySelector(`[data-csplan="${code}"]`), split = t && t.closest(".cs-split"), tile = split && split.querySelector(".cs-people .stf-tile.pick");
    if (!tile) return null;
    const T = root.LMTurnover, W = T && T.who ? T.who(code) : null, name = tile.dataset.name || "", SF = root.LeadMiStaffing;
    if (!W || !W.by || !name) return { name, by: {}, of: days.length * 6, none: true };
    const same = (a, b) => SF && SF.samePerson ? SF.samePerson(a, b) : String(a).toLowerCase() === String(b).toLowerCase();
    const k = Object.keys(W.full || {}).find(x => same(W.full[x], name)); const by = {}, of = days.length * 6;
    if (k) days.forEach(dw => Object.entries(W.by[dw] || {}).forEach(([h, s]) => String(s).split(",").forEach(x => { const [kk, c] = x.split(":"); if (kk === k) by[h] = (by[h] || 0) + +c / of; })));
    return { name, by, of, none: !k || !Object.keys(by).length };
  }
  const shadeOf = v => v >= 0.75 ? 4 : v >= 0.5 ? 3 : v >= 0.25 ? 2 : v >= 0.1 ? 1 : 0;   // under 1 day in 10 is left plain, so a one-off double doesn't paint the night
  const LAST_PICK = {};
  const tipAt = tip => tip ? ` data-tip="${esc(tip)}" tabindex="0"` : "";
  function view(code, P, A, pay) {
    const d = grpOf(SEL[code] != null ? SEL[code] : today()), gd = grp(d).days, D = dayOf(P, d), G = P.days[d] || [];
    const had = A ? Array.from({ length: 24 }, (_, h) => gd.reduce((t, k) => t + A.by[k][h], 0) / gd.length) : null;   // Mon–Thu: the average of the four days
    const mix = d === 1 && mixed(P);
    const week = weekOf(P), V = vsCap(P);
    const hadDay = had ? had.reduce((a, b) => a + b, 0) : null, hadWeek = A ? WEEK.reduce((t, k) => t + A.by[k].reduce((a, b) => a + b, 0), 0) : null;
    const T = root.LMTurnover, W = T && T.hrs ? T.hrs(code) : null, worked = W ? W.wk + (+W.sal || 0) : hadWeek, miss = W ? +W.miss || 0 : 0;   // the same hours the card's badge uses
    const tabs = GROUPS.map(g => `<button type="button" data-csplanday="${g.k}" data-code="${esc(code)}" class="${g.k === d ? "on" : ""}">${g.n}</button>`).join("");
    const head = P.pos.map(p => `<th>${esc(p.n)}${p.s ? '<span class="s">salaried</span>' : isKit(p) ? '<span class="s">closed when empty</span>' : ""}</th>`).join("");
    const me = picked(code, gd);
    const body = ROWS.map(h => { const t = tone(D.per[h], had ? had[h] : null), tip = (D.per[h] || (had && had[h] >= 0.05)) ? tipAt(whoTip(code, gd, h)) : "";
      const v = me ? me.by[h] || 0 : 0, sh = shadeOf(v), mine = sh ? ` csp-me m${sh}` : "", mt = sh ? ` data-tip="${esc(`${me.name}: on ${Math.round(v * me.of)} of ${me.of} ${gd.length > 1 ? "Mon–Thu days" : DOW[gd[0]] + "s"} in this hour`)}" tabindex="0"` : "";
      return `<tr><td class="hr${mine}"${mt}>${label(h)}</td>${G.map((g, i) => cell(g[h], P.pos[i], D.per[h] > 0)).join("")}<td class="tot${mine}"${tip}>${D.per[h] || ""}</td>${had ? `<td class="had ${t}"${had[h] >= 0.05 ? tip : ""}>${had[h] >= 0.05 ? nf1.format(had[h]) : ""}</td>` : ""}</tr>`; }).join("");
    const money = pay && pay.rate > 0 ? (() => { const dl = D.hourly * pay.rate, wk = week.hourly * pay.rate, mo = wk * 4 + (+pay.salary || 0) + (+pay.benefits || 0);
      return lines([[`Labor, ${d === 1 ? "each Mon–Thu day" : gName(d)}`, usd(dl), ""], ["Labor, week", usd(wk), ""], ["Labor, month", usd(mo), ""]], ` data-tip="Only admins with pay access see this.\nHourly hours × the average pay rate of ${esc(usd(pay.rate * 100).replace("$", "$").replace(/(\d\d)$/, ".$1"))}; a month is 4 weeks${pay.salary ? ", plus the manager's salary" : ""}${pay.benefits ? " and tax and benefits" : ""}."`); })() : "";
    const off = had ? ROWS.filter(h => tone(D.per[h], had[h]) === "lo").length : 0, over = had ? ROWS.filter(h => tone(D.per[h], had[h]) === "hi").length : 0;
    return `<div class="csp-top"><div class="seg csp-days" role="tablist" aria-label="Day of the week">${tabs}</div>
        <span class="csp-note">${had ? `${off ? `<b class="c-bad">${off} hour${off === 1 ? "" : "s"} short</b>` : ""}${off && over ? " · " : ""}${over ? `<b class="c-warn">${over} over</b>` : ""}${off || over ? " on " : "On plan every hour on "}${d === 1 ? "Mon–Thu" : gName(d) + "s"} · punches ${esc(day(A.from))} – ${esc(day(A.to))} (${A.n} week${A.n === 1 ? "" : "s"})` : "Punches not loaded yet"}</span></div>
      ${me ? `<div class="csp-mekey" role="status">${me.none ? `No punches for <b>${esc(me.name)}</b> on ${d === 1 ? "Mon–Thu" : gName(d) + "s"} in the last 6 weeks.` : `Shaded: the hours <b>${esc(me.name)}</b> usually works on ${d === 1 ? "Mon–Thu" : gName(d) + "s"}, last 6 weeks. <span class="csp-sw m1"></span>rarely <span class="csp-sw m2"></span><span class="csp-sw m3"></span><span class="csp-sw m4"></span>most days.`} Click them again to clear.</div>` : ""}
      <div class="csp-wrap"><table class="csp"><thead><tr><th></th>${head}<th class="tot">Plan</th>${had ? '<th class="had" data-tip="People on the clock in that hour, an average of these weekdays over the latest weeks of punches. Red: half a person or more under the plan. Amber: over.">Punches</th>' : ""}</tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><td class="hr">Hours</td>${G.map(g => `<td>${g.reduce((a, b) => a + b, 0) || ""}</td>`).join("")}<td class="tot">${D.hours}</td>${had ? `<td class="had">${nf1.format(hadDay)}</td>` : ""}</tr></tfoot></table></div>
      ${mix ? `<p class="csp-note c-warn">Monday to Thursday aren't the same in this saved plan. This shows Monday; the week counts each day as saved. Open Edit to choose which day Mon–Thu uses.</p>` : ""}
      ${lines([dayRow(d, D), weekRow(week), worked != null ? ["Week, punches", Math.round(worked), "hours worked, an average week"] : null].concat(limitRows(V, worked, miss)))}${money}
      ${P.pos.some(p => p.s) && mgrWords(code) ? `<div class="csp-src">${esc(mgrWords(code))}</div>` : ""}
      ${P.file || P.byName ? `<div class="csp-src">${P.file ? "From " + esc(P.file) : ""}${P.byName ? `${P.file ? ", " : ""}last saved by ${esc(P.byName)}` : ""}${P.at ? " on " + esc(new Date(P.at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })) : ""}.</div>` : ""}`;
  }
  /* The figures under a grid, one to a line: a fixed-width label, the number right-aligned in a fixed-width column, then its words, so nothing
     moves when the day or the numbers change. rows: [label, number, words, class] */
  const lines = (rows, attr) => `<div class="csp-lines"${attr || ""}>${rows.filter(Boolean).map(([l, n, w, c]) => `<span class="l">${l}</span><b class="n${c ? " " + c : ""}">${n}</b><span class="w${c ? " " + c : ""}">${w || ""}</span>`).join("")}</div>`;
  const dayRow = (d, D) => [d === 1 ? "Each Mon–Thu day" : gName(d), D.hourly, `hourly hours${D.hours !== D.hourly ? ` · ${D.hours} with salaried` : ""}`];
  const weekRow = w => ["Week, plan", w.hourly, `hourly hours${w.hours !== w.hourly ? ` · ${w.hours} with salaried` : ""}`];
  // the plan against the limit, and (worked: hours punched in an average week, salaried included) the punches against it, as the card's badge says
  const limitRows = (V, worked, miss) => !V ? [["Limit", "", '<span class="csp-note">No hours limit set yet</span>']] : [
    ["Limit", V.cap, `a week${V.sal ? ` · ${V.h} hourly + the manager's ${V.sal}` : ""}`],
    ["Plan vs limit", V.over > 0 ? V.over : V.over < 0 ? -V.over : "", V.over > 0 ? "hours over" : V.over < 0 ? "hours to spare" : "right at it", V.over > 0 ? "c-bad" : ""],
    worked != null ? (x => ["Punches vs limit", x.d || "", (x.k === "at" ? `at it (within ${Math.round(HRS.AT * 100)}%)` : `hours ${x.k}`) + (miss ? ` · <span class="csp-low">⚠ reads low: ${miss} shift${miss === 1 ? "" : "s"} missing a clock time</span>` : ""), x.k === "over" ? "c-bad" : x.k === "under" ? "c-warn" : ""])(side(worked, V.cap)) : null];
  const role = () => S().role || "", csAdmin = () => typeof root.isAdmin === "function" && root.isAdmin() && (typeof root.adminScope !== "function" || root.adminScope() !== "bk");
  const mine = code => !S()._sim && !!code;   // the page only shows people their own stores, and firestore.rules checks the store again on save; "View as" can't save
  // Who sets the weekly limit: admins for C-stores, and anyone an admin ticks in Settings → People & access (config/cs_limits). firestore.rules checks the same.
  let LIM = null, limAsk = null;
  const loadLim = () => LIM ? Promise.resolve(LIM) : limAsk || (limAsk = FS.getDoc(FS.doc(FS.db, "config", "cs_limits")).then(d => LIM = (d.exists() && d.data().setters) || {}).catch(() => LIM = {}).finally(() => { limAsk = null; }));
  const limitsChanged = () => { LIM = null; loadLim().then(() => fill(document)); };
  const canLimit = code => csAdmin() || (!S()._sim && !!code && !!(LIM || {})[String(S().email || "").toLowerCase()]);   // sets the hours limit
  const canEdit = code => canLimit(code) || (/^(director|coach|manager)$/.test(role()) && mine(code));   // arranges people on the grids
  const flag = P => { const V = vsCap(P); return V && V.over > 0 ? `<span class="pill bad tmtip" tabindex="0" data-tip="${esc(`The plan has ${V.plan} hours a week; the limit is ${capOf(V)}.\nThe GM can save it over the limit, so it shows here for the Director and District Manager.`)}">${V.over} hrs over limit</span>` : ""; };
  const box = (code, inner, P) => `<details class="stf-covtile csp-tile" open${canLimit(code) ? ` data-cspdrop="${esc(code)}"` : ""}><summary><span class="car">▸</span><b>Coverage plan</b>${P ? flag(P) : ""}<span class="grow"></span>${canEdit(code) ? `<button type="button" class="btn sm" data-csplanedit="${esc(code)}">Edit</button>` : ""}</summary><div class="stf-covbody">${inner}</div></details>`;
  async function html(code) {
    css();
    await loadLim(); const P = await load(code); if (!P) return box(code, canLimit(code) ? dropZone(code) : `<p class="csp-note">No plan yet for this store.${canEdit(code) ? " Start one under Edit." : ""}</p>`);
    return box(code, view(code, P, actual(code), await loadPay(code)), P);
  }
  // the empty box, for those who may set the limit: drop its labor module on it, or pick it, instead of building a plan box by box
  const dropZone = code => `<div class="csp-drop"><b>No plan yet.</b> Drag this store's labor module (the Excel file) here, or <label class="btn sm"><input type="file" accept=".xlsx,.xls" data-csptile="${esc(code)}" hidden>choose the file</label><span class="csp-note">To build one by hand, use Edit.</span></div>`;
  const slot = code => `<div data-csplan="${esc(code)}"></div>`;
  // the store's hours against its limit, for the store page's header; "not set up yet" until a plan is loaded
  const badge = code => `<span class="org-act info" data-cspbadge="${esc(code)}" style="background:var(--surface)">Goals and hours: not set up yet</span>`;
  /* The store card's hours badge: hourly people's punched hours in an average week of the latest 6 full weeks against the store's weekly
     limit, both without salaried people (turnover.js works the hours out). Stores with no plan or no limit get none. AT: within this share of
     the limit counts as at it. */
  const HRS = { AT: 0.02 };
  const hrsPill = code => `<span data-csphrs="${esc(code)}" style="display:contents"></span>`;
  const side = (have, cap) => { const d = Math.round(have - cap); return Math.abs(have - cap) <= cap * HRS.AT ? { k: "at", d: 0 } : d > 0 ? { k: "over", d } : { k: "under", d: -d }; };
  function hrsFill(s, P) {
    const V = P && vsCap(P), T = root.LMTurnover, W = T && T.hrs ? T.hrs(s.dataset.csphrs) : null; const no = (t, tip) => { s.innerHTML = `<span class="pill na tmtip" tabindex="0" data-tip="${tip}">${t}</span>`; };
    if (!V) return no("No limit set", "This store has no coverage plan with a weekly limit yet."); if (!W) return no("No data yet", "Not enough punches yet to say.");
    const sal = +W.sal || 0, all = W.wk + sal, x = side(all, V.cap), text = x.k === "at" ? "At limit" : `${x.d} hrs ${x.k} limit`;
    const by = P.cap && (P.cap.byName || P.cap.at) ? `\nThe ${V.h} was set${P.cap.byName ? ` by ${P.cap.byName}` : ""}${P.cap.at ? ` on ${new Date(P.cap.at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ""}${P.file ? `, with the labor module ${P.file}` : ""}.` : "";
    const tip = [`An average week, ${day(W.from)} – ${day(W.to)} (${W.n} full weeks of punches):`,
      `Worked: ${Math.round(all)} hours${sal ? ` (${Math.round(W.wk)} hourly + ${Math.round(sal)} salaried)` : ""}`,
      `Limit: ${V.cap} hours${V.sal ? ` (${V.h} hourly + the manager's ${V.sal})` : ""}`,
      `Difference: ${x.k === "at" ? `at the limit (within ${Math.round(HRS.AT * 100)}%)` : `${x.d} ${x.k}`}`].join("\n")
      + (V.sal && !sal ? "\nNo salaried punches in those weeks, so the manager's hours show as not worked." : "") + by
      + (W.miss ? `\n⚠ ${W.miss} shift${W.miss === 1 ? "" : "s"} in those weeks ${W.miss === 1 ? "is" : "are"} missing a clock-in or clock-out and ${W.miss === 1 ? "isn't" : "aren't"} counted, so worked hours read low.` : "")
      + "\nClick to sort the stores by this.";
    // data-rank: cardsort.js sorts the cards by it, most over first; stores with no plan or limit have no number and go last
    s.innerHTML = `<span class="pill ${x.k === "over" ? "bad" : x.k === "at" ? "ok" : "warn"} tmtip" style="text-decoration:none" tabindex="0" data-rank="hours vs limit" data-rankv="${Math.round(all - V.cap)}" data-tip="${esc(tip)}">${esc(text)}${W.miss ? ' <span class="csp-low" aria-label="reads low: shifts missing a clock time">⚠</span>' : ""}</span>`;
    if (root.LMSort && root.LMSort.dress) root.LMSort.dress(s.closest("[data-sortable]"));   // the badge arrives after the cards are drawn
  }
  function badgeFill(s, P) {
    const V = vsCap(P), w = P ? weekOf(P).hours : 0;
    if (!P) return;
    s.className = "org-act tmtip " + (!V ? "info" : V.over > 0 ? "bad" : "ok"); s.style.background = V ? "" : "var(--surface)"; s.tabIndex = 0;
    s.textContent = !V ? `Hours: plan ${w} a week · no limit set` : V.over > 0 ? `Hours: plan ${w} a week, ${V.over} over the limit of ${V.cap}` : `Hours: plan ${w} of ${V.cap} a week`;
    s.dataset.tip = `Every hour a week in the store's coverage plan, salaried manager included${V ? `, against its limit: ${capOf(V)}` : ""}. Hiring goals aren't set up for C-stores yet.`;
  }
  // On a phone the plan sits above the people, so a tap on someone can leave their shaded hours off screen: bring the plan up once per pick
  function reveal(s) {
    const code = s.dataset.csplan, k = s.querySelector(".csp-mekey"), who = k ? k.querySelector("b").textContent : "";
    if (who && who !== LAST_PICK[code] && root.innerWidth < 1000) { const r = s.getBoundingClientRect(); if (r.top < 0 || r.top > root.innerHeight * 0.6) s.scrollIntoView({ behavior: "smooth", block: "start" }); }
    LAST_PICK[code] = who;
  }
  function fill(el) {
    (el || document).querySelectorAll("[data-csphrs]").forEach(s => load(s.dataset.csphrs).then(P => hrsFill(s, P)).catch(() => {}));
    (el || document).querySelectorAll("[data-cspbadge]").forEach(s => load(s.dataset.cspbadge).then(P => badgeFill(s, P)).catch(() => {}));
    (el || document).querySelectorAll("[data-csplan]").forEach(s => html(s.dataset.csplan).then(h => { s.innerHTML = h; reveal(s); })
      .catch(e => { console.warn("C-store plan", e); s.innerHTML = box(s.dataset.csplan, '<p class="csp-note">Couldn\'t load the plan. Reload to try again.</p>'); }));
  }
  function css() {
    if (!root.document || document.getElementById("csp-css")) return;
    const s = document.createElement("style"); s.id = "csp-css";
    s.textContent = `.csp-tile{margin:0 14px 12px;background:var(--surface);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow-sm)}
      .csp-tile>summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:12px;outline:0}
      .csp-tile>summary::-webkit-details-marker{display:none}.csp-tile>summary:hover{background:var(--tint)}.csp-tile>summary:focus-visible{box-shadow:inset 0 0 0 2px var(--navy)}
      .csp-tile>summary .car{color:var(--muted);transition:transform .12s}.csp-tile[open]>summary .car{transform:rotate(90deg)}
      .csp-tile[open]>summary{border-bottom:1px solid var(--line);border-radius:12px 12px 0 0}.csp-tile>.stf-covbody{padding:10px 14px 14px;overflow-x:auto}
      .csp-drop{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;padding:16px;border:2px dashed var(--line-2);border-radius:10px;background:var(--surface-2);color:var(--ink-2);font-size:.88rem}
      .csp-drop .csp-note{flex-basis:100%}[data-cspdrop].csp-over{box-shadow:0 0 0 3px var(--navy)}[data-cspdrop].csp-over .csp-drop{border-color:var(--navy);background:var(--tint)}
      .csp-tile summary .btn{margin-left:8px}.csp-top{display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;margin:4px 0 10px}.csp-note{color:var(--muted);font-size:.82rem}
      .csp-days button{min-width:44px}.csp-wrap{overflow:auto;border:1px solid var(--line);border-radius:10px;background:var(--surface);width:max-content;max-width:100%}
      .csp{border-collapse:collapse;font-size:.8rem;font-variant-numeric:tabular-nums}.csp th,.csp td{border-bottom:1px solid var(--line);border-right:1px solid var(--line);padding:3px 10px;text-align:center;white-space:nowrap;color:var(--ink-2)}
      .csp tr>:last-child{border-right:0}.csp tbody tr:last-child td{border-bottom:1px solid var(--line-2)}
      .csp thead th{background:var(--surface-2);color:var(--navy);font-weight:800;font-size:.76rem;vertical-align:bottom;max-width:120px;white-space:normal;padding:6px 10px;border-bottom:1px solid var(--line-2)}
      .csp thead th .s{display:block;font-weight:600;font-size:.68rem;color:var(--muted)}
      .csp td.hr{text-align:left;color:var(--muted);font-weight:600;background:var(--surface-2)}
      .csp td.on{background:var(--tint-2);color:var(--navy);font-weight:800}.csp td.on.sal{background:var(--tint);color:var(--navy-800);font-weight:700}.csp td.on.kit{background:var(--tint-2)}
      .csp td.shut{color:var(--faint);font-size:.7rem;font-style:italic;background:repeating-linear-gradient(135deg,var(--surface-2) 0 6px,var(--surface) 6px 12px)}
      .csp .tot{font-weight:800;color:var(--ink);background:var(--surface-2)}.csp .had{font-weight:800}
      .csp td.had.lo{background:var(--bad-bg);color:var(--bad)}.csp td.had.hi{background:var(--warn-bg);color:var(--warn)}.csp td.had.ok{color:var(--ok)}
      .csp tfoot td{font-weight:800;color:var(--ink);background:var(--surface-2);border-bottom:0}
      .csp td[data-tip]{cursor:help}
      .csp td.csp-me.m1,.csp-sw.m1{background:#d4cff2}.csp td.csp-me.m2,.csp-sw.m2{background:#a99fe3}.csp td.csp-me.m3,.csp-sw.m3{background:#6c61c8;color:#fff}.csp td.csp-me.m4,.csp-sw.m4{background:var(--navy);color:#fff}
      .csp td.hr.csp-me{font-weight:700}.csp-mekey{margin:0 0 8px;font-size:.82rem;color:var(--ink-2);display:flex;flex-wrap:wrap;align-items:center;gap:4px}
      .csp-sw{display:inline-block;width:14px;height:14px;border-radius:3px;vertical-align:-2px;border:1px solid var(--line)}.csp-low{color:var(--warn);font-weight:700}.pill .csp-low{color:inherit}.csp td[data-tip]:focus-visible{outline:2px solid var(--navy);outline-offset:-2px}
      .csp-lines{display:grid;grid-template-columns:10.5em 5.5em minmax(0,1fr);gap:3px 10px;margin-top:10px;font-size:.86rem;color:var(--ink-2);align-items:baseline}
      .csp-lines .n{color:var(--ink);text-align:right;font-variant-numeric:tabular-nums}.csp-lines .n.c-bad,.csp-lines .w.c-bad{color:var(--bad)}.csp-lines .n.c-warn,.csp-lines .w.c-warn{color:var(--warn)}.csp-src{color:var(--muted);font-size:.76rem;margin-top:6px}
      .cspm{position:fixed;inset:0;background:rgba(20,16,74,.45);z-index:9000;display:flex;align-items:flex-start;justify-content:center;padding:3vh 2vw;overflow:auto}
      .cspm-box{background:var(--surface);border-radius:14px;box-shadow:var(--shadow-md);width:min(1100px,100%);padding:14px 18px 18px}.cspm-box h3{margin:0;color:var(--navy)}
      .cspm-row{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;margin:10px 0}.cspm .csp td.cell{cursor:pointer;user-select:none;min-width:38px}.cspm .csp td.cell:hover{box-shadow:inset 0 0 0 2px var(--navy)}
      .cspm .csp thead input[type=text]{width:100px;font-size:.78rem;padding:2px 6px}.cspm .csp thead th .s{display:block;font-weight:600;font-size:.68rem;color:var(--muted)}.cspm .csp thead label{display:block;font-weight:600;font-size:.7rem;color:var(--muted)}.cspm .x{border:0;background:none;color:var(--bad);cursor:pointer;font-weight:800}
      .cspm ul{margin:6px 0;padding-left:18px;font-size:.85rem}.cspm .warn{color:var(--warn)}`;
    document.head.appendChild(s);
  }

  /* ---------- Settings → C-store coverage plans ---------- */
  const ED = { code: "", P: null, pay: null, d: 1, files: null, dirty: false };
  const stores = () => root.LMCStore ? root.LMCStore.all() : [];   // car washes too: Vishal's workbook has theirs
  const nameOf = c => { const r = root.LMCStore && root.LMCStore.find(c); return (r && r.name) || c; };
  const blank = code => ({ code, cap: null, pos: [{ n: "Cashier 1", s: false }, { n: "Cashier 2", s: false }, { n: "GM", s: true }], days: Object.fromEntries(WEEK.map(k => [k, [Array(24).fill(0), Array(24).fill(0), Array(24).fill(0)]])), file: "" });
  const copy = P => JSON.parse(JSON.stringify(P));
  // code: one store, from its page. None: Settings, for admins, with every C-store and the labor modules.
  async function open(code) {
    if (code ? !canEdit(code) : !csAdmin()) { if (root.toast) toast(code ? "Only this store's GM, District Manager, Director, an admin or someone who sets C-store hours limits can change its plan." : "Only admins for C-stores can load plans."); return; }
    css(); ED.files = null; ED.dirty = false; ED.one = !!code; ED.d = SEL[code] != null ? SEL[code] : 1;
    await pick(code || ED.code || (stores()[0] || {}).code || "");
  }
  async function pick(code) {
    ED.code = code; ED.P = null; ED.pay = null; ED.posEdit = false; draw();
    if (!code) return;
    const [P, pay] = await Promise.all([load(code).catch(() => null), loadPay(code)]);
    if (ED.code !== code) return;
    ED.P = P ? copy(P) : null; ED.pay = pay ? Object.assign({}, pay) : null; ED.dirty = false; draw();
  }
  function draw() {
    let m = document.getElementById("cspModal");
    if (!m) { m = document.createElement("div"); m.id = "cspModal"; m.className = "cspm"; document.body.appendChild(m); m.addEventListener("click", click); m.addEventListener("change", change); m.addEventListener("input", input); }
    const opts = stores().map(r => `<option value="${esc(r.code)}"${r.code === ED.code ? " selected" : ""}>${esc(r.name)}${r.code in PLAN && !PLAN[r.code] ? " · no plan" : ""}</option>`).join("");
    m.innerHTML = `<div class="cspm-box" role="dialog" aria-label="C-store coverage plans" data-cspdrop="${ED.one ? esc(ED.code) : ""}">
      <div style="display:flex;align-items:center;gap:10px"><h3>C-store coverage plans</h3><span style="flex:1"></span><button class="btn" data-cspclose>Close</button></div>
      <p class="csp-note">Who is on in each hour, for every day of the week. Admins, and the people they pick in Settings, set how many hourly hours a week each store can have; the GM arranges people within that.${ED.one ? "" : " Load the labor modules (a workbook per store like PQS5.xlsx, or one workbook with a tab per store) to start."}</p>
      <div class="cspm-row">${ED.one ? `<b>${esc(nameOf(ED.code))}</b>` : `<label class="btn"><input type="file" accept=".xlsx,.xls" multiple data-cspfiles hidden> Load Labor Module</label><span class="csp-note">or drag all of them in here at once</span>${ED.files ? "" : `<select data-cspstore style="min-width:220px">${opts}</select>`}`}</div>
      ${ED.files ? files() : editor()}</div>`;
  }
  function files() {
    const F = ED.files, ok = F.filter(f => f.plan && f.plan.code && f.on);
    const nf = new Set(F.map(f => f.name)).size, nt = F.filter(f => f.many).length;
    return `<h4 style="margin:6px 0">Read ${nf} file${nf === 1 ? "" : "s"}${nt ? `, ${nt} store tabs` : ""}</h4><ul>${F.map((f, i) => !f.plan ? `<li class="warn">${esc(f.name)}: couldn't read it. LeadMi looks for one sheet with positions across the top (Cashier, Kitchen, GM…), hours down the side (5am – 6am, 6am – 7am…) and the number of people on in each box. If this labor module is laid out another way, send it to IT so LeadMi can learn it.</li>`
      : !f.plan.code && f.many ? `<li class="warn">${esc(f.name)}, tab "${esc(f.plan.sheet)}" (${esc(f.plan.title)}): which store is this? <select data-cspfilestore="${i}"><option value="">Pick the store…</option>${stores().map(r => `<option value="${esc(r.code)}">${esc(r.name)}</option>`).join("")}</select> or leave it out.</li>`
      : !f.plan.code ? `<li class="warn">${esc(f.name)}: couldn't tell which store it is (no "PQS" number in the name or title). Rename it like PQS5.xlsx, or drop it on that store's plan box.</li>`
      : f.other ? `<li class="warn">${esc(f.name)}${f.many ? `, tab "${esc(f.plan.sheet)}"` : ""}: this is ${esc(nameOf(f.plan.code))}'s, not this store's. Load it on that store or in Settings.</li>`
      : (() => { const x = dayOf({ pos: f.plan.pos, days: { 1: f.plan.grid } }, 1), tab = f.many || (f.plan.sheet && /\d+\s*days/i.test(f.plan.sheet));
        return `<li><label><input type="checkbox" data-cspfile="${i}"${f.on ? " checked" : ""}> <b>${esc(nameOf(f.plan.code))}</b></label> · ${esc(f.name)}${tab ? ` (tab "${esc(f.plan.sheet)}")` : ""}${f.mine ? " (no store number in it, so it goes to this store)" : ""}${f.picked ? " (store picked by hand)" : ""} · ${f.plan.pos.map(p => esc(p.n) + (p.s ? " (salaried)" : "")).join(", ")} · ${x.hours} hours a day, ${x.hourly} hourly, so ${x.hourly * 7} hourly a week${f.plan.half ? ` · <span class="warn">${f.plan.half} half-person box${f.plan.half === 1 ? "" : "es"} rounded to whole people</span>` : ""}${f.had ? ' · <span class="warn">replaces the saved plan</span>' : ""}</li>`; })()).join("")}</ul>
      <p class="csp-note">Each file's one day becomes all seven days; change any day afterwards.${payOK() ? " Pay rate, salary and benefits are saved where only admins with pay access can see them." : " You don't have pay access, so pay rates in the files are skipped."}</p>
      <div class="cspm-row"><button class="btn" data-cspcancel>Cancel</button><button class="btn primary" data-cspsavefiles ${ok.length ? "" : "disabled"}>Save ${ok.length} plan${ok.length === 1 ? "" : "s"}</button></div>`;
  }
  function editor() {
    if (!ED.code) return '<p class="csp-note">No C-stores loaded yet.</p>';
    if (!ED.P) return `<p class="csp-note">${ED.code in PLAN ? "No plan yet for this store." : "Loading…"}</p>${ED.code in PLAN ? '<button class="btn" data-cspnew>Start a blank plan</button>' : ""}`;
    const P = ED.P, d = grpOf(ED.d), G = P.days[d], D = dayOf(P, d), mix = d === 1 && mixed(P);
    const tabs = GROUPS.map(g => `<button type="button" data-cspday="${g.k}" class="${g.k === d ? "on" : ""}">${g.n}</button>`).join("");
    const head = !ED.posEdit ? P.pos.map(p => `<th>${esc(p.n)}${p.s ? '<span class="s">salaried</span>' : ""}</th>`).join("") : P.pos.map((p, i) => `<th><input type="text" value="${esc(p.n)}" data-cspname="${i}" aria-label="Position name"><label><input type="checkbox" data-cspsal="${i}"${p.s ? " checked" : ""}> salaried</label><button class="x" data-cspdel="${i}" title="Remove this position">×</button></th>`).join("");
    const body = ROWS.map(h => `<tr><td class="hr">${label(h)}</td>${G.map((g, i) => cell(g[h], P.pos[i], D.per[h] > 0, mix ? "" : ` data-cspcell="${i}_${h}"`)).join("")}<td class="tot">${D.per[h] || ""}</td></tr>`).join("");
    const pay = payOK() ? `<div class="cspm-row"><b>Pay</b> <label>Average pay rate $<input type="number" step="0.01" min="0" data-csppay="rate" value="${ED.pay && ED.pay.rate != null ? ED.pay.rate : ""}" style="width:6em"></label>
      <label>Manager's salary a month $<input type="number" step="1" min="0" data-csppay="salary" value="${ED.pay && ED.pay.salary != null ? ED.pay.salary : ""}" style="width:7em"></label>
      <label>Tax and benefits a month $<input type="number" step="1" min="0" data-csppay="benefits" value="${ED.pay && ED.pay.benefits != null ? ED.pay.benefits : ""}" style="width:7em"></label><span class="csp-note">Only admins with pay access see these.</span></div>` : "";
    return `<div class="cspm-row"><div class="seg csp-days">${tabs}</div><span class="csp-note">Click a box to add a person (click again for 2, then empty).</span></div>
      ${mix ? `<div class="cspm-row csp-mix"><span class="c-warn"><b>Monday to Thursday aren't the same in this saved plan.</b> Pick the day Mon–Thu should use:</span>${[1, 2, 3, 4].map(k => `<button class="btn sm" data-cspmon="${k}">${DOW[k]} (${dayOf(P, k).hours} hrs)</button>`).join("")}</div>` : ""}
      <div class="cspm-row"><span class="csp-note">Copy ${gName(d)} to:</span><button class="btn sm" data-cspcopy="all"${mix ? " disabled" : ""}>Every day</button>${GROUPS.filter(g => g.k !== d).map(g => `<button class="btn sm" data-cspcopy="${g.k}"${mix ? " disabled" : ""}>${g.n}</button>`).join("")}<span style="flex:1"></span>${ED.posEdit ? '<button class="btn sm" data-cspadd>+ Position</button>' : ""}<button class="btn sm" data-csppos aria-pressed="${!!ED.posEdit}">${ED.posEdit ? "Done with positions" : "Edit positions"}</button></div>
      <div class="csp-wrap"><table class="csp"><thead><tr><th></th>${head}<th class="tot">Total</th></tr></thead><tbody>${body}</tbody>
      <tfoot><tr><td class="hr">Hours</td>${G.map(g => `<td>${g.reduce((a, b) => a + b, 0) || ""}</td>`).join("")}<td class="tot">${D.hours}</td></tr></tfoot></table></div>
      ${lines([dayRow(d, D), weekRow(weekOf(P))].concat(limitRows(vsCap(P), null)))}
      ${P.pos.some(p => p.s) && mgrWords(ED.code) ? `<div class="csp-src">${esc(mgrWords(ED.code))}</div>` : ""}
      ${canLimit(ED.code) ? `<div class="cspm-row"><b>Hours limit</b> <label><input type="number" min="0" step="1" data-cspcap value="${P.cap && P.cap.h ? P.cap.h : ""}" style="width:6em"> hourly hours a week</label><span class="csp-note">Type hourly hours only. ${(w => w ? `The manager's ${w} salaried hours are added on top.` : "This plan has no salaried manager, so nothing is added.")(weekOf(P).hours - weekOf(P).hourly)} The GM arranges people within this.</span></div>` : P.cap ? `<p class="csp-note">Only admins and the people they pick can change the limit${P.cap.byName ? ` (last set by ${esc(P.cap.byName)})` : ""}.</p>` : ""}${pay}
      <div class="cspm-row" style="justify-content:flex-end"><button class="btn" data-cspclose>Cancel</button><button class="btn primary" data-cspsave ${ED.dirty && !mixed(P) ? "" : "disabled"}${mixed(P) ? ' title="Pick the day Mon–Thu uses first"' : ""}>Save ${esc(nameOf(ED.code))}</button></div>`;
  }
  const touch = () => { ED.dirty = true; if (ED.P) ED.P = fit(ED.P, ED.code); draw(); };
  const stamp = () => ({ at: Date.now(), by: String(S().email || ""), byName: String(S().name || "") });
  const payDoc = (code, p) => ({ code, rate: +p.rate || 0, salary: +p.salary || 0, benefits: +p.benefits || 0, ...stamp() });
  async function save(code, P, pay) {
    if (P.capNew !== undefined) { P.cap = P.capNew > 0 ? Object.assign({ h: P.capNew }, stamp()) : null; delete P.capNew; }
    P = fit(Object.assign({}, P, { code }), code);
    await FS.setDoc(FS.doc(FS.db, "cs_plans", code), toDoc(P, stamp()));
    if (pay && payOK() && csAdmin()) { await FS.setDoc(FS.doc(FS.db, "cs_plan_pay", code), payDoc(code, pay)); PAY[code] = payDoc(code, pay); }
    PLAN[code] = toPlan(toDoc(Object.assign({}, P, { code }), stamp()));
  }
  const err = e => root.fsErrorText ? root.fsErrorText(e) : (e && e.message) || String(e);
  async function click(e) {
    const t = e.target, q = s => t.closest(s);
    if (t.id === "cspModal" || q("[data-cspclose]")) { if (ED.dirty && !confirmLeave()) return; document.getElementById("cspModal").remove(); fill(document); return; }
    if (q("[data-cspcancel]")) { ED.files = null; return draw(); }
    if (q("[data-csppos]")) { ED.posEdit = !ED.posEdit; return draw(); }   // rename, salaried and remove stay out of the way until asked for
    if (q("[data-cspnew]")) { ED.P = blank(ED.code); return touch(); }
    const dy = q("[data-cspday]"); if (dy) { ED.d = +dy.dataset.cspday; return draw(); }
    const mo = q("[data-cspmon]"); if (mo) { const src = ED.P.days[+mo.dataset.cspmon]; [1, 2, 3, 4].forEach(k => { ED.P.days[k] = copy(src); }); return touch(); }
    const c = q("[data-cspcell]"); if (c) { const [i, h] = c.dataset.cspcell.split("_").map(Number), d = grpOf(ED.d), g = ED.P.days[d][i]; g[h] = (g[h] + 1) % 3; grp(d).days.forEach(k => { if (k !== d) ED.P.days[k] = copy(ED.P.days[d]); }); return touch(); }
    const cp = q("[data-cspcopy]"); if (cp) { const d = grpOf(ED.d), to = cp.dataset.cspcopy === "all" ? WEEK : grp(+cp.dataset.cspcopy).days; to.forEach(k => { if (k !== d) ED.P.days[k] = copy(ED.P.days[d]); }); return touch(); }
    if (q("[data-cspadd]")) { ED.P.pos.push({ n: "New position", s: false }); WEEK.forEach(k => ED.P.days[k].push(Array(24).fill(0))); return touch(); }
    const del = q("[data-cspdel]"); if (del) { const i = +del.dataset.cspdel; if (ED.P.pos.length < 2) return; ED.P.pos.splice(i, 1); WEEK.forEach(k => ED.P.days[k].splice(i, 1)); return touch(); }
    if (q("[data-cspsave]")) {
      try { await save(ED.code, ED.P, ED.pay); ED.dirty = false; draw(); if (root.toast) toast(`Saved ${nameOf(ED.code)}'s coverage plan`); }
      catch (x) { if (root.toast) toast("Couldn't save: " + err(x)); }
      return;
    }
    if (q("[data-cspsavefiles]")) {
      const L = ED.files.filter(f => f.plan && f.plan.code && f.on); let n = 0;
      for (const f of L) { const p = f.plan;
        const was = PLAN[p.code], P = { pos: p.pos, days: Object.fromEntries(WEEK.map(k => [k, copy(p.grid)])), file: f.name, cap: was && was.cap ? was.cap : null };
        if (!P.cap) P.capNew = weekOf(P).hourly;   // a store's first limit: the file's own weekly hours
        try { await save(p.code, P, p.rate != null ? { rate: p.rate, salary: p.salary, benefits: p.benefits } : null); n++; }
        catch (x) { if (root.toast) toast(`Couldn't save ${nameOf(p.code)}: ${err(x)}`); break; } }
      if (root.toast && n) toast(`Saved ${n} coverage plan${n === 1 ? "" : "s"}`);
      ED.files = null; if (n) await pick(L[0].plan.code); else draw(); return;
    }
  }
  const confirmLeave = () => root.confirm ? root.confirm("Leave without saving your changes?") : true;
  async function change(e) {
    const t = e.target;
    if (t.matches("[data-cspstore]")) { if (ED.dirty && !confirmLeave()) { t.value = ED.code; return; } return pick(t.value); }
    if (t.matches("[data-cspsal]")) { ED.P.pos[+t.dataset.cspsal].s = t.checked; return touch(); }
    if (t.matches("[data-cspfile]")) { ED.files[+t.dataset.cspfile].on = t.checked; return draw(); }
    if (t.matches("[data-cspfilestore]")) { const f = ED.files[+t.dataset.cspfilestore]; if (!t.value) return; f.plan.code = t.value; f.picked = true; f.on = true; await load(t.value).catch(() => null); f.had = !!PLAN[t.value]; return draw(); }
    if (t.matches("[data-cspfiles]")) return readFiles(t.files, "");
  }
  // Labor module workbooks -> the list to check before saving. only: one store's code (its page), so another store's file is set aside
  async function readFiles(list, only) {
    const F = [...list].filter(f => /\.xlsx?$/i.test(f.name)); if (!F.length) { if (root.toast) toast("Those aren't Excel files. Use the stores' labor modules (.xlsx)."); return; }
    const X = root.lmLib ? await root.lmLib("XLSX") : root.XLSX; if (!X) { if (root.toast) toast("The spreadsheet reader didn't load. Try again."); return; }
    const out = [];
    for (const f of F) { let L = []; try { L = fromBooks(X, X.read(await f.arrayBuffer(), { type: "array" }), f.name); } catch (x) { console.warn("plan file", x); }
      if (!L.length) { out.push({ name: f.name, plan: null }); continue; }
      const many = L.length > 1;
      if (only) {   // dropped on a store's box: that store's tab, or a file (or its one tab) with no store in it
        const own = L.find(p => p.code === only), bare = L.filter(p => !p.code);
        L = own ? [own] : bare.length === 1 ? bare : L;
        if (!own && bare.length === 1) { L[0].code = only; L[0].mine = true; }
      }
      for (const plan of L) {
        if (plan.code) await load(plan.code).catch(() => null);
        const other = !!(only && plan.code !== only);
        out.push({ name: f.name, many, plan, other, mine: !!plan.mine, on: !!plan.code && !other, had: !!(plan.code && PLAN[plan.code]) }); } }
    ED.files = out; draw();
  }
  // files dropped or picked on a store's box (code) or in Settings ("")
  async function openFiles(list, code) {
    if (code ? !canLimit(code) : !csAdmin()) { if (root.toast) toast(code ? "Only admins and people who set C-store hours limits can load a store's labor module." : "Only admins for C-stores can load plans."); return; }
    const inModal = !!document.getElementById("cspModal");
    if (inModal && ED.dirty && !confirmLeave()) return;
    css(); ED.dirty = false; ED.one = !!code; if (code) ED.code = code; if (!inModal) ED.P = null;
    await readFiles(list, code);
  }
  function input(e) {
    const t = e.target;
    if (t.matches("[data-cspname]")) { ED.P.pos[+t.dataset.cspname].n = t.value; ED.dirty = true; const b = document.querySelector("[data-cspsave]"); if (b) b.disabled = false; }
    if (t.matches("[data-cspcap]")) { ED.P.capNew = t.value === "" ? 0 : Math.max(0, Math.round(+t.value)); ED.dirty = true; const b = document.querySelector("[data-cspsave]"); if (b) b.disabled = false; }
    if (t.matches("[data-csppay]")) { ED.pay = Object.assign({}, ED.pay, { [t.dataset.csppay]: t.value === "" ? null : +t.value }); ED.dirty = true; const b = document.querySelector("[data-cspsave]"); if (b) b.disabled = false; }
  }
  if (root.document) {
    document.addEventListener("click", e => {
      const b = e.target.closest && e.target.closest("[data-csplanday]"); if (b) { e.preventDefault(); SEL[b.dataset.code] = +b.dataset.csplanday; const s = b.closest("[data-csplan]"); if (s) html(s.dataset.csplan).then(h => { s.innerHTML = h; }); return; }
      const ed = e.target.closest && e.target.closest("[data-csplanedit]"); if (ed) { e.preventDefault(); e.stopPropagation(); open(ed.dataset.csplanedit); }
    });
    document.addEventListener("change", e => { const t = e.target; if (t.matches && t.matches("[data-csptile]") && t.files.length) openFiles(t.files, t.dataset.csptile); });
    // drag labor modules onto a store's plan box or into Settings
    const zone = e => e.target.closest && e.target.closest("[data-cspdrop]"), files = e => e.dataTransfer && [...(e.dataTransfer.types || [])].includes("Files");
    document.addEventListener("dragover", e => { const z = zone(e); if (!z || !files(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; z.classList.add("csp-over"); });
    document.addEventListener("dragleave", e => { const z = zone(e); if (z && !z.contains(e.relatedTarget)) z.classList.remove("csp-over"); });
    document.addEventListener("drop", e => { const z = zone(e); if (!z || !files(e)) return; e.preventDefault(); z.classList.remove("csp-over"); openFiles(e.dataTransfer.files, z.dataset.cspdrop); });
    let t = 0; root.addEventListener("leadmi-goals", () => { clearTimeout(t); t = setTimeout(() => fill(document), 500); });   // punches arrived (turnover.js)
    root.addEventListener("leadmi-scope", () => { Object.keys(PLAN).forEach(k => delete PLAN[k]); Object.keys(PAY).forEach(k => delete PAY[k]); });
  }
  root.LMCsPlan = { limitersChanged: limitsChanged, whoTip, badge, hrsPill, HRS, side, GROUPS, mixed, fit, mgrWords, parse, fromBook, fromBooks, codeOf, dayOf, weekOf, vsCap, everyDay, toPlan, toDoc, actual, view, slot, fill, open, load };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMCsPlan;
})(typeof window !== "undefined" ? window : globalThis);
