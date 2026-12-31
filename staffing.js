/* ============================================================
   LeadMi · Staffing view
   Compares each store's GM / AGM / Shift Manager counts against
   the District Managers' Bench Planning targets, and shows
   hour-by-hour on-clock coverage from the punch export.

   Mount:  window.renderStaffing(container, window.LM)
   Reads:  LM.punches  [{store, date, empId, first, last, role, inAt, outAt, hours, adj}]
           LM.payroll  [{store, empId, name, role, rate, reg, ot, prem, total}]   (optional)
           LM.findmi   raw FindMi alignment payload                             (optional)
           LM.stores   {num: {num, name, fullName, dmId, dmName, doName}}       (optional)
           LM.range    {from, to}                                               (optional)
   Owns:   Bench Planning Template import (xlsx), saved in localStorage.
   ============================================================ */
(function (global) {
  "use strict";

  const DEFAULT_TARGETS = { gm: 1, agm: 1, shift: 6 };
  const BENCH_KEY = "leadmi.bench.v1";
  const MGR_ROLES = { "Mgmt Salary": "sal", "Manager": "sal", "Mgmt Hrly": "hrly" };
  const MAX_PUNCH_HOURS = 16;
  const PERIOD_DAYS = 14;              // punch exports come every 2 weeks; default view = latest period          // longer punches are almost always a missed punch-out
  const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const CODE_LABEL = { R: "Ready now", R1: "Ready ≤1 mo", R2: "Ready 2–3 mo", MIT: "In training", N: "New", M: "Meets", AR: "At risk" };

  /* ---------- small helpers ---------- */
  const tip = (t, l) => (window.tipHtml ? window.tipHtml(t, l) : "");
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const digits = s => (String(s ?? "").match(/\d+/g) || []).join("");
  const normName = s => {
    s = String(s || "").trim();
    if (s.includes(",")) { const [l, f] = s.split(","); s = f + " " + l; }
    return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();
  };
  // Doc ids for FindMi-only people keep the original key (accents dropped to a space) so saved bench notes stay attached.
  const idName = s => { s = String(s || "").trim(); if (s.includes(",")) { const [l, f] = s.split(","); s = f + " " + l; } return s.toLowerCase().replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim(); };
  // Same person if first and last tokens match (handles middle names, "Last, First" and nicknames sharing a last name + first initial)
  const samePerson = (a, b) => {
    const x = normName(a).split(" "), y = normName(b).split(" ");
    if (!x[0] || !y[0]) return false;
    const lx = x[x.length - 1], ly = y[y.length - 1];
    return lx === ly && (x[0] === y[0] || x[0][0] === y[0][0]);
  };
  const titleName = s => window.cleanName ? window.cleanName(s) : String(s || "").trim();
  const parseTs = s => { const d = new Date(s); return isNaN(d) ? null : d.getTime(); };
  const isoDay = t => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const fmtDay = iso => { if (!iso) return ""; const d = new Date(iso + "T00:00:00"); return d.toLocaleDateString(undefined, { month: "short", day: "numeric" }); };
  const hourLabel = h => (h % 12 === 0 ? 12 : h % 12) + (h < 12 ? "a" : "p");

  /* ---------- Bench Planning Template import ---------- */
  function loadBench() { try { return JSON.parse(localStorage.getItem(BENCH_KEY)) || { files: {} }; } catch (e) { return { files: {} }; } }
  function saveBench(b) { try { localStorage.setItem(BENCH_KEY, JSON.stringify(b)); } catch (e) { /* storage full or blocked */ } }

  // One store tab of the template: column B holds section headers (GM / AGM / Shift Managers / ...),
  // names sit under each header in B, readiness code in E, Shift Manager Target under its header in I.
  function parseBenchSheet(ws, XLSX) {
    // Read by absolute column (A=0), whatever the sheet's used range starts at.
    const rng = XLSX.utils.decode_range(ws["!ref"] || "A1:A1"), rows = [];
    for (let r = 0; r <= rng.e.r; r++) { const row = []; for (let c = 0; c <= Math.min(rng.e.c, 30); c++) { const cell = ws[XLSX.utils.encode_cell({ r, c })]; row.push(cell ? cell.v : null); } rows.push(row); }
    let unit = null, target = null, section = null;
    const out = { gm: [], agm: [], shift: [], hipo: [], tm: [] };
    const SECTIONS = { "gm": "gm", "agm": "agm", "shift managers": "shift", "high potential team members": "hipo", "team members": "tm" };
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r] || [];
      const b = String(row[1] ?? "").trim();
      if (/^unit$/i.test(b)) { unit = String(row[2] ?? "").trim(); continue; }
      const key = SECTIONS[b.toLowerCase()];
      if (key) {
        section = key;
        const ti = row.findIndex(v => /shift manager target/i.test(String(v ?? "")));
        if (ti >= 0) { const v = Number((rows[r + 1] || [])[ti]); if (isFinite(v) && v > 0) target = v; }
        continue;
      }
      if (section && b && !/^(code|r|r1|r2|mit|n|m|ar)$/i.test(b)) {
        out[section].push({ name: b, code: String(row[4] ?? "").trim().toUpperCase(), hired: row[2] || null, rate: row[3] ?? null, comments: String(row[5] ?? "").trim(), mentor: String(row[7] ?? "").trim() });
      }
    }
    if (!unit) return null;
    return { unit, num: digits((unit.match(/#\s*(\d{3,6})/) || [])[1] || ""), shiftTarget: target, ...out };
  }

  function parseBenchWorkbook(wb, XLSX, fileName) {
    let dm = "";
    const ab = wb.Sheets["Area Bench Plan"] || wb.Sheets["District Bench Plan"];
    if (ab) { const v = ab["I2"] && ab["I2"].v; if (v && !/'s stores$/i.test(String(v))) dm = String(v).trim(); }
    if (!dm) dm = String(fileName || "").split(/\s+-\s+/)[0].trim();
    const stores = [], promos = [];
    const ps = wb.Sheets["Promotions"];
    if (ps) {
      const rng = XLSX.utils.decode_range(ps["!ref"] || "A1:A1");
      for (let r = 3; r <= rng.e.r; r++) {
        const v = c => { const cell = ps[XLSX.utils.encode_cell({ r, c })]; return cell ? cell.v : null; };
        const name = String(v(1) ?? "").trim();
        if (!name || /^name$/i.test(name) || /^john doe$/i.test(name)) continue;   // header and the template's sample row
        // Excel serial dates count days in UTC; read them as UTC so a winter date imported in summer (or the reverse) doesn't land a day early.
        const d = x => x instanceof Date ? isoDay(x.getTime()) : typeof x === "number" ? new Date(Math.round((x - 25569) * 864e5)).toISOString().slice(0, 10) : String(x || "");
        promos.push({ name, location: String(v(2) ?? ""), hired: d(v(3)), prevTitle: String(v(5) ?? ""), prevRate: v(6), newTitle: String(v(7) ?? ""), newRate: v(8), effective: d(v(9)) });
      }
    }
    wb.SheetNames.forEach(n => {
      if (/^(promotions|area bench plan|district bench plan|competency list)$/i.test(n)) return;
      const s = parseBenchSheet(wb.Sheets[n], XLSX);
      if (s) { s.tab = n; stores.push(s); }
    });
    return { dm, fileName, importedAt: Date.now(), stores, promos };
  }

  async function ensureXLSX() {
    const X = await global.lmLib("XLSX"); if (!X) throw new Error("Couldn't load the spreadsheet reader");
    return X;
  }

  async function importBenchFiles(files) {
    const XLSX = await ensureXLSX();
    const bench = loadBench(); const added = [];
    for (const f of files) {
      const wb = XLSX.read(await f.arrayBuffer(), { type: "array", cellDates: true });
      const parsed = parseBenchWorkbook(wb, XLSX, f.name);
      bench.files[f.name] = parsed; added.push(parsed);
    }
    saveBench(bench);
    return added;
  }

  /* ---------- FindMi: GM / AGM per store, DM per store ---------- */
  function findmiStores(findmi) {
    const out = {};
    const rests = (findmi && findmi.restaurants) || {};
    const coaches = (findmi && findmi.areaCoaches) || {};
    Object.values(rests).forEach(r => {
      let num = digits(r.storeNumber) || ((String(r.storeName || "").match(/\b(\d{3,6})\b/) || [])[1] || "");
      num = num.replace(/^0+(?=\d)/, "");   // FindMi pads: "#02479" -> "2479"
      if (!num) return;
      let mgrs = Array.isArray(r.managers) && r.managers.length ? r.managers : [];
      if (!mgrs.length) {
        if ((r.storeManager || "").trim()) mgrs.push({ name: r.storeManager, title: "GM" });
        if ((r.assistantManager || "").trim()) mgrs.push({ name: r.assistantManager, title: "AGM" });
      }
      let ids = Array.isArray(r.assignedAreaCoachIds) ? r.assignedAreaCoachIds : r.assignedAreaCoachIds && typeof r.assignedAreaCoachIds === "object" ? Object.values(r.assignedAreaCoachIds) : r.assignedAreaCoachId ? [r.assignedAreaCoachId] : [];
      out[num] = { num, fullName: r.storeName || "", managers: mgrs.filter(m => (m.name || "").trim()), dmNames: ids.map(id => coaches[id] && coaches[id].name).filter(Boolean) };
    });
    return out;
  }

  /* ---------- core computation ---------- */
  function storeLabelFromPunch(p) {
    // fallback name when FindMi has no store: "BKALVORD22027" -> "Alvord"
    const g = String(p.group || "").replace(/^BK/i, "").replace(/\d+$/, "");
    return g ? g.charAt(0).toUpperCase() + g.slice(1).toLowerCase() : "";
  }

  function compute(LM, opts) {
    const punchesAll = (LM && LM.punches) || [];
    const fm = findmiStores(LM && LM.findmi);
    const lmStores = (LM && LM.stores) || {};
    const bench = loadBench();
    const benchByNum = {}, benchUnmatched = [];
    Object.values(bench.files).forEach(f => f.stores.forEach(s => {
      const rec = Object.assign({ dm: f.dm }, s);
      if (s.num) benchByNum[s.num] = rec; else benchUnmatched.push(rec);
    }));

    // date window
    const days = punchesAll.map(p => p.date).filter(Boolean).sort();
    const dataFrom = (LM && LM.range && LM.range.from) || days[0] || "";
    const dataTo = (LM && LM.range && LM.range.to) || days[days.length - 1] || "";
    const addDays = (iso, n) => isoDay(new Date(iso + "T00:00:00").getTime() + n * 864e5);
    const to = (opts && opts.to) || dataTo;
    let from = (opts && opts.from) || (dataTo ? addDays(dataTo, -(PERIOD_DAYS - 1)) : "");
    if (dataFrom && from < dataFrom) from = dataFrom;
    // the same-length window just before, to see who started or stopped punching as a manager
    const spanDays = from && to ? Math.round((new Date(to + "T00:00:00") - new Date(from + "T00:00:00")) / 864e5) + 1 : 0;
    const prevTo = from ? addDays(from, -1) : "", prevFrom = from ? addDays(from, -spanDays) : "";
    const hasPrev = !!(dataFrom && prevFrom >= dataFrom);   // only compare against a fully covered prior period
    const prevShift = {};   // store -> Map(empId -> name) of Mgmt Hrly punchers in the prior window
    if (hasPrev) punchesAll.forEach(p => {
      if (p.role !== "Mgmt Hrly" || p.date < prevFrom || p.date > prevTo) return;
      (prevShift[p.store] || (prevShift[p.store] = new Map())).set(p.empId, titleName((p.first || "") + " " + (p.last || "")));
    });
    const punches = punchesAll.filter(p => (!from || p.date >= from) && (!to || p.date <= to));
    // Hours without a manager go by the latest 6 full weeks, as an average week. People are counted over the latest 2 weeks: who's here now.
    const week = opts && opts.from ? null : global.LMShiftLead ? LMShiftLead.bkSpan() : null, hFrom = week ? week.from : from, hTo = week ? week.to : to;
    const nDays = from && to ? Math.round((new Date(to + "T00:00:00") - new Date(from + "T00:00:00")) / 864e5) + 1 : 0;

    // per store, per employee
    const stores = {};
    const S = num => stores[num] || (stores[num] = { num, emps: {}, label: "" });
    let longPunches = 0;
    punches.forEach(p => {
      const st = S(p.store);
      if (!st.label) st.label = storeLabelFromPunch(p);
      const e = st.emps[p.empId] || (st.emps[p.empId] = { empId: p.empId, name: titleName((p.first || "") + " " + (p.last || "")), roles: {}, hours: 0, last: "" });
      e.roles[p.role] = (e.roles[p.role] || 0) + (Number(p.hours) || 0);
      e.hours += Number(p.hours) || 0;
      if (p.date > e.last) e.last = p.date;

      const a = parseTs(p.inAt), b = parseTs(p.outAt);
      if (a != null && b != null && (b - a) / 36e5 > MAX_PUNCH_HOURS) longPunches++;   // left out of the hours
    });

    const allNums = new Set([...Object.keys(stores), ...Object.keys(benchByNum)]);
    const rows = [];
    allNums.forEach(num => {
      const st = stores[num] || { num, emps: {}, label: "" };
      const fnum = fmNumOf(num);
      if (!inScope(fnum)) return;
      const fmS = fm[fnum] || fm[num], lmS = lmStores[fnum] || lmStores[num], bp = benchByNum[num] || benchByNum[fnum];
      const emps = Object.values(st.emps).map(e => {
        const sal = (e.roles["Mgmt Salary"] || 0) + (e.roles["Manager"] || 0), hr = e.roles["Mgmt Hrly"] || 0, crew = e.roles["Crew"] || 0;
        e.kind = sal > 0 && sal >= hr ? "sal" : hr > 0 ? "hrly" : "crew";
        if (e.kind === "crew" && (sal || hr)) e.kind = sal >= hr ? "sal" : "hrly";
        e.mgmtHours = sal + hr; e.crewHours = crew;
        return e;
      });

      // GM / AGM: FindMi is the source of truth; fall back to the bench plan, then to salaried punches.
      let gm = [], agm = [], gmSrc = "";
      if (fmS && fmS.managers.length) {
        fmS.managers.forEach(m => { const t = String(m.title || "").toUpperCase(); (/AGM|ASSIST/.test(t) ? agm : gm).push({ name: titleName(m.name), train: /train/i.test(m.title || "") }); });
        gmSrc = "FindMi";
      } else if (bp && (bp.gm.length || bp.agm.length)) {
        gm = bp.gm.map(x => ({ name: titleName(x.name) })); agm = bp.agm.map(x => ({ name: titleName(x.name) })); gmSrc = "Bench plan";
      } else {
        const sal = emps.filter(e => e.kind === "sal").sort((a, b) => b.mgmtHours - a.mgmtHours);
        if (sal[0]) gm.push({ name: sal[0].name, guess: true });
        sal.slice(1).forEach(e => agm.push({ name: e.name, guess: true }));
        gmSrc = sal.length ? "Salaried punches" : "";
      }
      // mark on-clock status for each GM/AGM
      const salEmps = emps.filter(e => e.kind === "sal");
      [...gm, ...agm].forEach(m => { const hit = emps.find(e => samePerson(e.name, m.name)); m.hours = hit ? hit.hours : 0; m.onClock = !!hit; if (hit) hit._title = gm.includes(m) ? "GM" : "AGM"; });

      // Shift managers = anyone clocking Mgmt Hrly at this store who isn't the GM/AGM
      const shift = emps.filter(e => (e.roles["Mgmt Hrly"] || 0) > 0 && !e._title).sort((a, b) => b.hours - a.hours);
      // Who joined or left the store's management this period.
      // Hires, rehires, transfers and terms come from the import history (LM.people events);
      // promotions and step-downs show up as people who started or stopped clocking as Mgmt Hrly.
      const prev = prevShift[num] || new Map();
      const joined = [], left = [], seenJ = new Set(), seenL = new Set();
      const people = (LM && LM.people) || null;
      if (people) Object.entries(people).forEach(([eid, pp]) => (pp.events || []).forEach(ev => {
        if (!ev.d || ev.d < from || ev.d > to || !MGR_ROLES[ev.role]) return;
        const nm = titleName(pp.name || ""), role = ev.role === "Mgmt Hrly" ? "shift mgr" : "salaried mgr";
        if (ev.store === num && /^(hire|rehire|transfer)$/.test(ev.t) && !seenJ.has(eid)) { seenJ.add(eid); joined.push({ empId: eid, name: nm, why: { hire: "new hire", rehire: "rehire", transfer: "transfer in" }[ev.t] + ", " + role, d: ev.d }); }
        if (((ev.t === "term" && ev.store === num) || (ev.t === "transfer" && ev.from === num)) && !seenL.has(eid)) { seenL.add(eid); left.push({ empId: eid, name: nm, why: (ev.t === "term" ? "left" : "transferred out") + ", " + role, d: ev.d }); }
      }));
      if (hasPrev) {
        shift.forEach(e => { if (!prev.has(e.empId) && !seenJ.has(e.empId)) { seenJ.add(e.empId); joined.push({ empId: e.empId, name: e.name, why: "started clocking as shift mgr" }); } });
        prev.forEach((n, id) => {
          const now = st.emps[id];
          if (seenL.has(id) || (now && (now.roles["Mgmt Hrly"] || now._title))) return;
          const pp = people && people[id];
          seenL.add(id); left.push({ empId: id, name: n, why: pp && pp.status === "inactive" ? "left" : now ? "clocking as crew now" : "no punches this period" });
        });
      }
      const otherSal = salEmps.filter(e => !e._title);
      const crew = emps.filter(e => e.kind === "crew");

      // bench plan readiness
      const ready = liveReady(fnum);

      // hours with crew and no manager (shiftlead.js): an average week, or the total when dates were picked
      const cov = (global.LMShiftLead && hFrom && (week ? LMShiftLead.cover(fnum) : LMShiftLead.cover(fnum, hFrom, hTo))) || { gap: 0, maybe: 0, byDowHour: {}, heat: null };

      const targets = storeTargets(fnum, LM);
      const name = (lmS && String(lmS.name || "").replace(/\s*·?\s*#\s*\d+\s*$/, "").trim()) || (fmS && fmS.fullName.replace(/burger\s*king|#?\s*\d{3,6}/gi, "").replace(/[-•\s]+$|^[-•\s]+/g, "").trim()) || (bp && bp.unit.replace(/#\s*\d+\s*/, "")) || st.label || "Store";
      const dm = (lmS && lmS.dmName) || (fmS && fmS.dmNames.join(", ")) || (bp && bp.dm ? bp.dm + " (bench plan)" : "") || "Unassigned";
      const short = { gm: Math.max(0, targets.gm - gm.length), agm: gm.length >= 2 ? 0 : Math.max(0, targets.agm - agm.length), shift: Math.max(0, targets.shift - shift.length), team: Math.max(0, targets.team - crew.length - agm.length) };
      const status = short.gm ? "bad" : (short.agm || short.shift >= 3) ? "warn" : short.shift ? "watch" : "ok";
      rows.push({ num, name, dm, doName: (lmS && lmS.doName) || "", gm, agm, gmSrc, shift, joined, left, otherSal, crew, targets, short, status, ready, bench: bp || null,
                  hasPunches: !!stores[num], gapHours: cov.gap, maybeHours: cov.maybe, gapRed: !!cov.red, gapFew: !!cov.few, gapWk: !!week, gapByDowHour: cov.byDowHour, heat: cov.heat, empCount: emps.length });
    });

    const rank = { bad: 0, warn: 1, watch: 2, ok: 3 };
    rows.sort((a, b) => a.dm.localeCompare(b.dm) || rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
    return { rows, from, to, hFrom, hTo, hWeeks: week ? week.n : 0, hasPrev, prevFrom, prevTo, dataFrom, dataTo, nDays, longPunches, benchFiles: Object.values(bench.files), benchUnmatched, hasFindMi: !!(LM && LM.findmi), hasPunches: punchesAll.length > 0 };
  }

  /* ---------- styles (scoped under .stf, uses the app's CSS variables) ---------- */
  const CSS = `
  .stf{display:flex;flex-direction:column;gap:12px;padding:0 0 24px;width:100%}
  .stf .lm-thead,.stf .lm-sum,.stf .lm-tools{margin:0 !important}
  .stf h2.stf-title{font-family:var(--font-display,serif);font-size:1rem;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--navy,#251d7f)}
  .stf .stf-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .stf .stf-bar .grow{flex:1;min-width:0}
  .stf .stf-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
  .stf .stf-cards .stat .v{font-variant-numeric:tabular-nums}
  .stf .stf-cards.lm-sum>.stat{flex:0 0 max(118px,calc((100% - (var(--boxes) - 1)*10px)/var(--boxes)))}   /* one width at every level and store */
  .stf .stf-fcard{font:inherit;color:inherit;text-align:left;cursor:pointer;width:100%;transition:transform .08s,box-shadow .08s}
  .stf .stf-fcard:hover{box-shadow:var(--shadow-md,0 4px 12px rgba(0,0,0,.12));transform:translateY(-1px)}
  .stf .stf-fcard:focus-visible{outline:3px solid var(--navy,#251d7f);outline-offset:2px}
  .stf .stf-fcard.on{outline:3px solid var(--ink,#0f172a);outline-offset:-1px;background:var(--tint,#eef0fb)}
  .stf .stf-fcard.on .l{color:var(--ink,#0f172a)}
  .stf .stf-filt{display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:8px 12px;border:2px dashed var(--ink,#0f172a);border-radius:10px;background:var(--surface,#fff);font-size:.85rem}
  .stf .stf-panel{background:var(--surface,#fff);border:1px solid var(--line,#dee1e8);border-top:3px solid var(--navy,#251d7f);border-radius:10px;box-shadow:var(--shadow-sm);overflow:hidden}
  .stf .stf-panel.accent{border-top-color:var(--red,#e8091b)}
  .stf table{width:100%;border-collapse:collapse;font-size:.82rem}
  .stf th{position:sticky;top:0;z-index:1;background:var(--surface-2,#f7f8fb);text-align:left;font-size:.66rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:var(--muted,#64748b);padding:8px 10px;border-bottom:1px solid var(--line,#dee1e8);white-space:nowrap}
  .stf td{padding:8px 10px;border-bottom:1px solid var(--line,#dee1e8);vertical-align:middle}
  .stf td.n,.stf th.n{text-align:center;font-variant-numeric:tabular-nums}
  .stf tr.stf-dm td{background:var(--tint,#eef0fb);font-weight:800;color:var(--navy-800,#1b1660);font-size:.76rem}
  .stf tr.stf-dm.tg{cursor:pointer}.stf tr.stf-dm.tg:hover td{background:#e2e5f7}.stf tr.stf-dm.tg:focus-visible{outline:2px solid var(--navy,#251d7f);outline-offset:-2px}.stf tr.stf-dm .car{display:inline-block;width:1.1em}
  .stf tr.stf-row{cursor:pointer}
  .stf tr.stf-row:hover td{background:var(--surface-2,#f7f8fb)}
  .stf tr.stf-row.sel td{background:var(--tint-2,#e0e7ff)}
  .stf .stf-who{font-size:.72rem;color:var(--muted,#64748b);max-width:200px;margin:0 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .stf .stf-muted{color:var(--muted,#64748b)}
  .stf .stf-pips{display:inline-flex;gap:3px;vertical-align:middle;margin-right:6px}
  .stf .stf-pip{width:9px;height:9px;border-radius:2px;background:var(--line-2,#cbd5e1)}
  .stf .stf-pip.on{background:var(--navy,#251d7f)}
  .stf .stf-pip.over{background:#7c74d6}
  .stf .stf-detail{display:grid;grid-template-columns:minmax(260px,340px) 1fr;gap:12px;align-items:start}
  @media (max-width:900px){.stf .stf-detail{grid-template-columns:1fr}}
  .stf .stf-board{position:relative;display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:12px;padding:12px 14px;align-items:start;background:var(--bg,#eaecf2)}
  .stf .stf-bk{grid-column:span 12;background:var(--surface,#fff);border:1px solid var(--line,#dee1e8);border-radius:12px;box-shadow:var(--shadow-sm);transition:box-shadow .12s,border-color .12s}
  .stf .stf-bk.gm,.stf .stf-bk.agm{grid-column:span 6}
  .stf .stf-bk>header{position:static;z-index:auto;box-shadow:none;flex-wrap:nowrap;display:flex;align-items:center;gap:8px;padding:9px 12px;border-bottom:1px solid var(--line,#dee1e8);background:var(--tint,#eef0fb);border-radius:12px 12px 0 0}
  .stf .stf-bk>header .n{flex:1;font-weight:800;color:var(--navy-800,#1b1660)}
  .stf .stf-bk>header .c{font-weight:800;font-variant-numeric:tabular-nums;white-space:nowrap}
  .stf .stf-bk.over-drop{border-color:var(--navy,#251d7f);box-shadow:0 0 0 3px var(--tint-2,#e0e7ff)}
  .stf .stf-bk.over-drop .stf-tiles{background:var(--surface-2,#f7f8fb)}
  .stf .stf-tiles{display:flex;flex-wrap:wrap;gap:10px;padding:12px;min-height:80px;align-content:flex-start;border-radius:0 0 12px 12px}
  .stf .stf-tile{width:200px;background:var(--surface,#fff);border:1px solid var(--line-2,#cbd5e1);border-left:4px solid var(--line-2,#cbd5e1);border-radius:9px;padding:8px 10px;box-shadow:var(--shadow-sm);user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;touch-action:manipulation;cursor:pointer}
  .stf .stf-tile.can{cursor:grab}
  .stf .stf-tile:hover,.stf .stf-tile:focus-visible{border-color:var(--navy,#251d7f);outline:none}
  .stf .stf-tile.pick{outline:2px solid var(--navy,#251d7f);outline-offset:1px}
  .stf .stf-tile .nm{display:flex;justify-content:space-between;gap:6px;align-items:center;font-weight:800}
  .stf .stf-tile .sub{display:flex;flex-wrap:wrap;gap:4px 6px;margin-top:2px;font-size:.74rem;color:var(--muted,#64748b)}
  .stf .stf-tile .mt{margin-top:4px;font-size:.74rem;color:var(--ink-2,#334155);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .stf .stf-tile.c-R,.stf .stf-tile.c-R1{border-left-color:var(--ok,#15803d)}.stf .stf-tile.c-R2{border-left-color:var(--info,#1d4ed8)}.stf .stf-tile.c-MIT{border-left-color:#7c3aed}.stf .stf-tile.c-AR{border-left-color:var(--bad,#b91c1c)}
  .stf .stf-tile.hp-copy{background:#fef9c3;border-color:#facc15;border-left-color:#eab308}
  .stf .stf-tile.hp-copy:hover,.stf .stf-tile.hp-copy:focus-visible{border-color:#ca8a04}
  /* High Potential is a small tag in the top right corner, so it doesn't read like a job to fill. While someone is dragged it stays in view. */
  .stf .cs-board{display:flex;flex-direction:column;align-items:stretch}
  .stf .stf-board .stf-bk.hipo{align-self:flex-end;justify-self:end;display:flex;align-items:center;max-width:100%;background:#fef9c3;border-color:#fde047;font-size:.78rem}
  .stf .stf-board .stf-bk.hipo>header{padding:5px 4px 5px 10px;border:0;background:none;white-space:nowrap}
  .stf .stf-board .stf-bk.hipo>header .c{display:none}
  .stf .stf-board .stf-bk.hipo .stf-tiles{min-height:0;padding:5px 8px 5px 4px;gap:6px;background:none}
  .stf .stf-board .stf-bk.hipo .stf-tile{width:auto;padding:2px 8px}
  .stf .stf-board .stf-bk.hipo .stf-tile .sub,.stf .stf-board .stf-bk.hipo .stf-tile .mt{display:none}
  .stf .stf-board .stf-bk.hipo .stf-seat{width:auto;min-height:0;padding:2px 4px;border:0;font-size:inherit;font-weight:600}
  .stf .stf-board .stf-bk.hipo .stf-ph{min-height:20px}
  .stf .stf-panel:has(.stf-board){overflow:clip}
  body.stf-drag-on .stf .stf-board .stf-bk.hipo{position:sticky;top:calc(var(--lm-hdr,68px) + 8px);z-index:31}
  .stf .pill.stf-hp{background:#fef08a;color:#854d0e}
  .stf .stf-hp-chk{white-space:nowrap;display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:7px;background:#fef9c3;font-size:.78rem;font-weight:700;color:#854d0e}
  .stf .stf-hp-chk input{width:auto}
  .stf .stf-tile.held{transform:scale(1.04);box-shadow:var(--shadow-md)}
  .stf .stf-tile.ghosted{opacity:.3}
  .stf-tile.lift{position:fixed;z-index:9999;pointer-events:none;margin:0;box-shadow:0 10px 26px rgba(20,16,74,.25);transform:rotate(-2deg);cursor:grabbing}
  .stf .stf-seat{width:200px;min-height:58px;border:2px dashed var(--line-2,#cbd5e1);border-radius:9px;display:flex;align-items:center;justify-content:center;text-align:center;padding:6px;font-size:.78rem;font-weight:700;color:var(--muted,#64748b)}
  .stf .stf-seat.need{border-color:#f4b4b4;color:var(--bad,#b91c1c);background:#fff7f7}
  .stf .stf-ph{width:4px;align-self:stretch;min-height:50px;background:var(--navy,#251d7f);border-radius:2px;margin:0 -7px}
  .stf .stf-badge{font-size:.7rem;font-weight:800;padding:2px 8px;border-radius:999px;white-space:nowrap}
  .stf .stf-badge.bad{background:var(--bad-bg,#fee2e2);color:var(--bad,#b91c1c)}.stf .stf-badge.ok{background:var(--ok-bg,#dcfce7);color:var(--ok,#15803d)}.stf .stf-badge.over{background:var(--info-bg,#eff6ff);color:var(--info,#1d4ed8)}
  .stf .stf-drawer{position:fixed;right:16px;top:calc(var(--lm-hdr,68px) + 8px);width:340px;max-height:calc(100vh - var(--lm-hdr,68px) - 20px);overflow:auto;z-index:40;background:var(--surface,#fff);border:1px solid var(--line,#dee1e8);border-top:3px solid var(--navy,#251d7f);border-radius:12px;box-shadow:0 10px 30px rgba(20,16,74,.22);padding:14px}
  .stf .stf-drawer h3{margin:0;font-size:1.05rem}
  .stf .stf-drawer .lbl{display:block;font-size:.66rem;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--muted,#64748b);margin:10px 0 3px}
  .stf .stf-drawer input,.stf .stf-drawer select,.stf .stf-drawer textarea{width:100%;box-sizing:border-box}
  .stf .stf-drawer .two{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  .stf .stf-moveto{display:flex;flex-wrap:wrap;gap:6px}
  .stf .stf-moveto .btn.on{background:var(--tint-2,#e0e7ff);border-color:var(--navy,#251d7f);color:var(--navy,#251d7f)}
  @media (max-width:760px){
    .stf .stf-board{padding:10px;gap:10px}
    .stf .stf-bk.gm,.stf .stf-bk.agm{grid-column:span 12}
    .stf .stf-tile,.stf .stf-seat,.stf .stf-whatif{width:calc(50% - 5px)}
    .stf .stf-bk.gm .stf-tile,.stf .stf-bk.agm .stf-tile,.stf .stf-bk.gm .stf-seat,.stf .stf-bk.agm .stf-seat{width:100%}
    .stf .stf-drawer{left:0;right:0;top:auto;bottom:0;width:auto;z-index:60;max-height:75vh;border-radius:14px 14px 0 0;padding-bottom:calc(14px + env(safe-area-inset-bottom))}
  }
  body.stf-drag-on{cursor:grabbing;user-select:none;-webkit-user-select:none}
  .stf .stf-sec{padding:12px 14px;border-bottom:1px solid var(--line,#dee1e8)}
  .stf .stf-sec:last-child{border-bottom:0}
  .stf .stf-sec h4{font-size:.66rem;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--muted,#64748b);margin:0 0 6px;display:flex;justify-content:space-between;gap:8px}
  .stf .stf-head{background:var(--tint,#eef0fb)}
  .stf .stf-head h3{font-size:1.05rem;font-weight:800;color:var(--ink,#14161f)}
  .stf .stf-person{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:3px 0;font-size:.82rem}
  .stf .stf-person .h{color:var(--muted,#64748b);font-variant-numeric:tabular-nums;font-size:.76rem;white-space:nowrap}
  .stf .stf-heat{display:grid;grid-template-columns:38px repeat(24,minmax(14px,1fr));gap:2px;font-size:.62rem;font-variant-numeric:tabular-nums}
  .stf .stf-heat .c{height:24px;border-radius:3px;display:flex;align-items:center;justify-content:center;font-weight:700;background:var(--surface-2,#f7f8fb)}
  .stf .stf-heat .c.gap{outline:2px solid var(--red,#e8091b);outline-offset:-2px}
  .stf .stf-heat .hd{color:var(--muted,#64748b);text-align:center;align-self:end}
  .stf .stf-heat .rl{color:var(--ink-2,#334155);font-weight:700;align-self:center}
  .stf .stf-drawer input.from-hr{color:var(--muted,#64748b);background:var(--surface-2,#f7f8fb)}
  .stf .stf-covtile{margin:0 14px 12px;background:var(--surface,#fff);border:1px solid var(--line,#dee1e8);border-radius:12px;box-shadow:var(--shadow-sm)}
  .stf .stf-covtile>summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:12px}
  .stf .stf-covtile>summary::-webkit-details-marker{display:none}
  .stf .stf-covtile>summary:hover{background:var(--tint,#eef0fb)}
  .stf .stf-covtile>summary .car{color:var(--muted,#64748b);transition:transform .12s}
  .stf .stf-covtile[open]>summary .car{transform:rotate(90deg)}
  .stf .stf-covtile[open]>summary{border-bottom:1px solid var(--line,#dee1e8);border-radius:12px 12px 0 0}
  .stf .stf-covtile .stf-covbody{overflow-x:auto}
  .stf .stf-legend{display:flex;gap:14px;flex-wrap:wrap;font-size:.72rem;color:var(--muted,#64748b);align-items:center}
  .stf .stf-legend i{display:inline-block;width:12px;height:12px;border-radius:3px;vertical-align:-2px;margin-right:4px}
  .stf .stf-empty{padding:36px 20px;text-align:center;color:var(--muted,#64748b);font-size:.85rem}
  .stf .stf-note{font-size:.74rem;color:var(--muted,#64748b);line-height:1.45}
  .stf .stf-note.info{color:var(--info,#1d4ed8)}
  .stf .stf-bar select,.stf .stf-bar input[type=date],.stf .stf-bar input[type=search]{font-size:.8rem;padding:6px 8px;border:1px solid var(--line-2,#cbd5e1);border-radius:7px;background:var(--surface,#fff);height:32px}
  .stf .stf-bar label.chk{display:inline-flex;align-items:center;gap:5px;font-size:.76rem;font-weight:600;color:var(--ink-2,#334155)}
  .stf .stf-scroll{max-height:62vh;overflow:auto}
  .stf .stf-wide{overflow-x:auto}
  .stf .stf-caret{display:inline-block;width:1em;color:var(--navy,#251d7f)}
  .stf tr.stf-exp > td{padding:0 0 12px 22px;background:var(--tint,#eef0fb);border-bottom:2px solid var(--navy,#251d7f)}
  .stf .stf-inl{background:var(--surface,#fff);border:1px solid var(--line,#dee1e8);border-radius:8px;overflow-x:auto}
  .stf .stf-inl th{position:static}
  .stf .stf-org{padding:4px 0 8px}
  .stf .stf-org .leaf.stf-leaf{width:280px;display:flex;flex-direction:column;gap:2px}
  .stf .stf-org .leaf.stf-leaf:focus-visible,.stf .stf-org .anc:focus-visible{outline:2px solid var(--navy,#251d7f);outline-offset:2px}
  .stf .stf-pills{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
  .stf .stf-org .focus .stf-pills{margin-top:0}
  .stf .stf-org .leaf .foot{align-items:center}
  .stf .stf-sheetdrop{margin-top:14px}
  .stf .stf-sug{color:var(--ink-2,#334155);font-weight:600}
  .stf td.n .stf-goal{display:block;font-size:.68rem;font-weight:600;color:var(--muted)}
  .stf .stf-goal{font-size:.72rem;font-weight:600;color:var(--muted);margin-left:4px}
  .stf .stf-gap{font-weight:800;white-space:nowrap}
  .stf .stf-whatif{position:relative;width:200px;min-height:58px;border:2px dashed var(--line-2,#cbd5e1);border-radius:9px;padding:8px 28px 8px 10px;color:var(--muted,#64748b);background:transparent;opacity:.75}
  .stf .stf-whatif .nm{font-weight:700;font-style:italic}
  .stf .stf-whatif .sub{font-size:.72rem;margin-top:2px}
  .stf .stf-whatif .x{position:absolute;top:4px;right:4px;border:0;background:none;color:inherit;font-size:1rem;line-height:1;cursor:pointer;padding:2px 6px;border-radius:6px}
  .stf .stf-whatif .x:hover,.stf .stf-whatif .x:focus-visible{background:var(--line,#e2e8f0)}
  .stf .stf-whatif-bar{display:flex;align-items:center;gap:10px;margin:0 0 8px;padding:6px 10px;border:1px dashed var(--line-2,#cbd5e1);border-radius:9px;font-size:.8rem;color:var(--muted,#64748b)}
  .stf .stf-wi-lines{position:absolute;left:0;top:0;pointer-events:none;color:var(--muted,#64748b);opacity:.7;z-index:2;overflow:visible} body.stf-drag-on .stf-wi-lines{display:none}
  .stf .stf-arrows{position:absolute;left:0;top:0;pointer-events:none;color:var(--ok,#15803d);opacity:.55;z-index:2;overflow:visible} body.stf-drag-on .stf-arrows{display:none}
  .stf .stf-tp{cursor:help} .stf .stf-badge.lmhome,.stf .pill.lmhome{background:#fff4e0;color:#9a5b00;cursor:help}
  .stf .stf-tile .lm-home{white-space:normal;max-width:100%} .stf .stf-plist{display:grid;gap:0} .stf .stf-plist .r{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:baseline;padding:8px 12px;border-bottom:1px solid var(--line)} .stf .stf-plist .r:last-child{border-bottom:0}
  .stf .stf-plist .who{background:none;border:0;padding:0;font:inherit;font-weight:700;color:var(--navy);cursor:pointer;text-align:left} .stf .stf-plist .who:hover{text-decoration:underline} .stf .stf-plist .sub{color:var(--muted);font-size:.8rem}
  .stf .stf-plist h3{font-size:.8rem;margin:0;padding:8px 12px;background:var(--surface-2);border-bottom:1px solid var(--line);color:var(--muted)} .stf .stf-gap.up{color:var(--ok,#15803d)} .stf .stf-mu[data-mu]{cursor:pointer} .stf .foot span.stf-tp,.stf .sub span.stf-tp{text-decoration:underline dotted;text-underline-offset:3px}
  .stf .stf-gap.need{color:var(--bad,#b91c1c)}
  .stf .stf-gap.ok{color:var(--ok,#15803d)}
  .stf .stf-gap.over{color:var(--muted)}
  .stf .stf-tgs{display:flex;gap:10px;flex-wrap:wrap}
  .stf .stf-tg{border:1px solid var(--line,#dee1e8);border-radius:8px;padding:8px 10px;min-width:130px;background:var(--surface,#fff)}
  .stf .stf-tg .l{font-size:.64rem;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--muted,#64748b)}
  .stf .stf-tg .row{display:flex;align-items:center;gap:6px;margin:3px 0;font-size:1.05rem}
  .stf .stf-tg input{width:62px;font-size:.9rem;padding:4px 6px}
  .stf .stf-tg .stf-sug{font-size:.72rem}
  `;

  /* ============================================================
     LIVE BENCH PLAN
     Built from live data (FindMi GM/AGM, LM.people / punches for everyone else),
     with code, mentor, section and promotions saved to Firestore "bench". Comments: comments.js.
     ============================================================ */
  const CODES = ["R", "R1", "R2", "MIT", "N", "M", "AR"];
  const CODE_PILL = { R: "ok", R1: "ok", R2: "info", MIT: "train", N: "na", M: "na", AR: "bad" };
  const SLOT_TITLE = { gm: "GM", agm: "AGM", shift: "Shift Manager", hipo: "Team Member", tm: "Team Member" };
  const SLOT_NAME = { gm: "GM", agm: "AGM", shift: "Shift Managers", hipo: "High Potential Team Members", tm: "Team Members" };
  const DRAG = { on: false };
  const LOCAL_BENCH = "leadmi.benchdocs.v1";   // used only when Firestore isn't available
  const BENCH = { docs: {}, loaded: false, err: "", unsub: null, local: false };
  let lastMount = null, pendingRender = false;

  // globals from index.html (classic-script lexical globals), read defensively
  const G = {
    session: () => { try { return typeof SESSION !== "undefined" ? SESSION : null; } catch (e) { return null; } },
    storeIndex: () => { try { return typeof storeIndex !== "undefined" ? storeIndex : null; } catch (e) { return null; } },
    aliases: () => { try { return (typeof config !== "undefined" && config && config.storeAliases) || {}; } catch (e) { return {}; } },
    canEdit: () => { try { return typeof unlocked !== "undefined" ? !!unlocked : true; } catch (e) { return true; } },
    editor: () => { const S = G.session(); if (S && S.name) return S.name; try { return typeof sessionName === "function" ? sessionName() : "editor"; } catch (e) { return "editor"; } },
  };
  const stripZeros = n => String(n || "").replace(/^0+(?=\d)/, "");
  // labor/payroll store number -> FindMi store number (exact, or a Settings alias)
  function fmNumOf(n) {
    n = stripZeros(n);
    const idx = G.storeIndex();
    if (idx) {
      if (idx[n]) return n;
      const al = stripZeros(digits(G.aliases()[n]));
      if (al && idx[al]) return al;
    }
    return n;
  }
  function inScope(fnum) {
    const S = G.session();
    if (!S || S.scope !== "stores" || !S.stores) return true;
    return S.stores.has(fnum);
  }
  function liveTarget(fnum) { const d = BENCH.docs["target_" + fnum]; return d && Number(d.shift) > 0 ? Number(d.shift) : 0; }
  // Suggestions from punch history: enough shift managers that a manager is on the clock every open hour,
  // and enough team members to cover the crew hours the store actually uses.
  const HIST = { key: "", data: {} };
  function storeHistory(LM) {
    const P = (LM && LM.punches) || [];
    const key = P.length + "|" + (P.length ? P[0].inAt + P[P.length - 1].inAt : "") + "|" + (G.storeIndex() ? Object.keys(G.storeIndex()).length : 0);
    if (HIST.key === key) return HIST.data;
    const by = {}, wk = d => { const t = new Date(d + "T00:00:00"); t.setDate(t.getDate() - t.getDay()); return isoDay(t.getTime()); };
    let crewH = 0, shiftH = 0; const crewPW = new Set(), shiftPW = new Set();
    P.forEach(p => {
      const f = fmNumOf(p.store), h = +p.hours || 0;
      const s = by[f] || (by[f] = { days: new Set(), crew: 0, shift: 0, sal: 0, slots: new Set() });
      s.days.add(p.date);
      if (p.role === "Crew") { s.crew += h; crewH += h; crewPW.add(p.empId + "|" + wk(p.date)); }
      else if (p.role === "Mgmt Hrly") { s.shift += h; shiftH += h; shiftPW.add(p.empId + "|" + wk(p.date)); }
      else s.sal += h;
      const a = parseTs(p.inAt), b = parseTs(p.outAt);
      if (a == null || b == null || b <= a || (b - a) / 36e5 > MAX_PUNCH_HOURS) return;
      for (let t = a; t < b; t += 36e5) { const d = new Date(t); s.slots.add(isoDay(t) + "|" + d.getHours()); }
    });
    const avgCrew = crewPW.size ? crewH / crewPW.size : 25, avgShift = shiftPW.size ? shiftH / shiftPW.size : 35;
    // company-wide managers on the clock per open hour (peaks need more than one)
    let mgrAll = 0, openAll = 0; Object.values(by).forEach(s => { mgrAll += s.shift + s.sal; openAll += s.slots.size; });
    const ratio = openAll ? Math.max(1, mgrAll / openAll) : 1.5;
    const out = {};
    Object.entries(by).forEach(([f, s]) => {
      const weeks = Math.max(1, s.days.size / 7);
      const open = s.slots.size / weeks, crew = s.crew / weeks, sal = s.sal / weeks;
      out[f] = { weeks, open: Math.round(open), crew: Math.round(crew), sal: Math.round(sal), avgCrew: Math.round(avgCrew), avgShift: Math.round(avgShift),
                 ratio: Math.round(ratio * 10) / 10, need: Math.round(open * ratio),
                 shift: Math.max(1, Math.round(Math.max(0, open * ratio - sal) / avgShift)), team: Math.max(1, Math.round(crew / avgCrew)) };
    });
    HIST.key = key; HIST.data = out; return out;
  }
  // Targets a GM / DM / Director set for a store; anything not set falls back to the history suggestion.
  function storeTargets(fnum, LM) {
    const d = BENCH.docs["target_" + fnum] || {}, h = storeHistory(LM)[fnum] || null;
    // the suggestion is LeadMi's one people count (Sales → Tune's blend of weekly sales and hours) once that store's sales
    // have loaded; until then, or without sales history, the punch-history suggestion below
    const L0 = typeof global.LMPeopleGoal === "function" ? global.LMPeopleGoal(fnum) : global.document && document.querySelector('script[src^="home.js"]') ? { loading: true } : null, wait = !!(L0 && L0.loading), L = wait ? null : L0;
    const isSet = k => d[k] !== undefined && d[k] !== null && d[k] !== "" && !isNaN(+d[k]);
    // while LeadMi is still counting (sales, punches or HR still loading) the goal says so instead of showing a stand-in that changes
    const pick = (k, sug, def, ls, w) => isSet(k) ? { v: +d[k], src: "set" } : w ? { v: sug != null ? sug : def, src: "loading" } : ls != null ? { v: ls, src: "leadmi" } : sug != null ? { v: sug, src: "suggested" } : { v: def, src: "default" };
    const t = { gm: pick("gm", null, 1), agm: pick("agm", null, 1), shift: pick("shift", h && h.shift, DEFAULT_TARGETS.shift, L && L.shift, wait), team: pick("team", h && h.team, 0, L && L.crew, wait) };
    return { gm: t.gm.v, agm: t.agm.v, shift: t.shift.v, team: t.team.v, src: { gm: t.gm.src, agm: t.agm.src, shift: t.shift.src, team: t.team.src }, hist: h, goal: L, counting: wait && (!isSet("shift") || !isSet("team")), by: d.by || "", at: d.at || 0 };
  }
  function canSetTargets() {
    return G.canEdit();   // who may edit is set per person in Settings → People & access
  }
  // "goal 6" under a count; hover says whether a manager set it or it is suggested from punches
  // Why a target is what it is, in plain words (shown on hover / keyboard focus)
  function whyTarget(T, k) {
    const src = T.src[k], v = T[k], H = T.hist;
    const label = { shift: "shift managers", team: "team members", gm: "GM", agm: "AGM" }[k];
    if (src === "loading") return `LeadMi is still counting this store's ${label}: sales, punches or HR are still loading.`;
    if (src === "set") return `Target of ${v} ${label} set by ${T.by || "a manager"}${T.at ? " on " + new Date(T.at).toLocaleDateString() : ""}.`;
    if (src === "leadmi" && T.goal) return `${v} ${label}: LeadMi's count for this store (${T.goal.label}), from an average week of sales.\nAdmins set how it's counted in Settings → Tune people formula.\nType a goal to set your own.`;
    if (src === "default" || !H) return `Company default of ${v} ${label}: not enough punch history at this store to suggest a number yet.`;
    const wk = `${H.weeks.toFixed(1)} weeks of punches`;
    if (k === "shift") return `About ${v} shift managers. The store is open about ${H.open} hours a week, and the company runs about ${H.ratio} managers per open hour, so it needs about ${H.need} manager hours. Salaried managers cover about ${H.sal}, leaving about ${Math.max(0, H.need - H.sal)} hours for shift managers at about ${H.avgShift} hours each. Based on ${wk}.`;
    if (k === "team") return `About ${v} team members. Crew worked about ${H.crew} hours a week here, and a team member averages about ${H.avgCrew} hours a week. Based on ${wk}.`;
    return `${v} ${label}.`;
  }
  function tgt(T, k) {
    const v = T[k], src = T.src[k], why = esc(whyTarget(T, k));
    if (src === "default" && (k === "shift" || k === "team")) return `<span class="stf-goal" data-tip="No punches or sales from this store in LeadMi yet, so there's no goal to suggest.\nImport its time punches on the Labor tab, or type a goal." tabindex="0">no punch data</span>`;
    return `<span class="stf-goal" data-tip="${why}" tabindex="0">goal ${src === "loading" ? "…" : v}</span>`;
  }
  // Plain-words gap: "Hire 2" / "Full" / "1 extra", with an icon so it doesn't rely on color
  // A store's badge shows the shortage first: extra team members don't cover missing shift managers.
  function storeGap(s) {
    if (s.noPunch) return `<span class="stf-gap over" tabindex="0" data-tip="No punches from this store in LeadMi yet, so it can't say who's needed.\nImport its time punches on the Labor tab.">No punch data</span>`;
    const short = Math.max(0, -s.varShift) + Math.max(0, -s.varTeam), extra = Math.max(0, s.varShift) + Math.max(0, s.varTeam);
    const t = ` tabindex="0" data-tip="${esc(varianceTip(s))}"`;
    if (s.T && s.T.counting) return `<span class="stf-gap"${t}>Counting…</span>`;
    const up = upCount(s);
    return (short ? `<span class="stf-gap need" data-rank="hire" data-rankv="${short}"${t}>⚠ Hire ${short}</span>` : extra ? `<span class="stf-gap over" data-rank="hire" data-rankv="${-extra}"${t}>${extra} extra</span>` : `<span class="stf-gap ok" data-rank="hire" data-rankv="0"${t}>✓ Full</span>`)
      + (up ? ` <span class="stf-gap up" data-rank="promo" data-rankv="${up}" data-rank0${t}>⬆ ${up} to consider promoting</span>` : "");
  }
  // the lines of a store's card (dmcard.js)
  function hireBadge(s) {
    const B = (t, tone, v) => LMDmCard.badge(t, tone, varianceTip(s), v == null ? "" : "hire", v);
    if (s.noPunch) return ""; if (s.T && s.T.counting) return B("Counting…", "na");
    const short = shortOf(s), extra = Math.max(0, s.varShift) + Math.max(0, s.varTeam);
    return short ? B(short === 1 ? "1 person" : `${short} people`, "bad", short) : B(extra ? `Full, ${extra} extra` : "Full", "ok", -extra);
  }
  // One store's Manager punches: poor when a GM isn't clocking in, fair when it's only an AGM. n: how many aren't, gm: a GM is one of them
  const outBadge = (n, gm, tip) => LMDmCard.badge(!n ? "Good" : gm ? "Poor" : "Fair", !n ? "ok" : gm ? "bad" : "warn", n ? `${gm ? "Poor: a GM" : "Fair: an AGM"} isn't clocking in.\n${tip}` : "Every salaried GM and AGM is clocking in.", "out", n && (gm ? 10 : 0) + n);
  const promoBadge = (n, tip) => LMDmCard.badge(n ? `${n} to consider` : "None", n ? "ok" : "na", n ? tip : "Nobody to consider promoting right now.", "promo", n);
  // under the lines, only when there's something to say, so nothing above it moves
  const moreLine = (ready, risk) => ready || risk ? `<div class="foot"><span>${ready ? `<span data-rank="ready" data-rank0>${ready} ready</span>` : ""}${ready && risk ? " · " : ""}${risk ? `<span class="c-bad" data-rank="risk" data-rank0>${risk} at risk</span>` : ""}</span></div>` : "";
  function gapCell(n, tipText) {
    const t = tipText ? ` tabindex="0" data-tip="${esc(tipText)}"` : "";
    return n < 0 ? `<span class="stf-gap need"${t}>⚠ Hire ${-n}</span>` : n > 0 ? `<span class="stf-gap over"${t}>${n} extra</span>` : `<span class="stf-gap ok"${t}>✓ Full</span>`;
  }
  // Who usually works days or nights, and what that says about this store (shifts.js). Kept on the store object, which is rebuilt when anything changes.
  function shiftsOf(s) { if (!global.LMShift || s.T.counting) return null; return s._sh || (s._sh = LMShift.store(s, tenureMo, expCut())); }
  const splitWords = (s, k) => { const R = shiftsOf(s); return R && R[k] ? LMShift.words(R[k]) : ""; };
  const splitWhy = (s, k) => { const R = shiftsOf(s); return R && R[k] ? "\n" + LMShift.why(R[k], R.when) : ""; };
  // AGMs are part of the team: they count toward the team member goal, as well as holding the AGM seat. "19 with 1 AGM"
  const teamHas = s => s.have.team + (s.agm.length ? ` with ${s.agm.length} AGM${s.agm.length === 1 ? "" : "s"}` : "");
  // Variance to fill = hourly people on the plan (shift managers + team members, AGMs included) minus their targets, like the store bench plan sheets
  // One line per point, in plain words: what to do, then the numbers.
  function varianceTip(s) {
    const line = (v, one, many, have, goal) => {
      const n = Math.abs(v), w = n === 1 ? one : many;
      return (v < 0 ? `You should have ${n} more ${w}.` : v > 0 ? `You have ${n} extra ${w}.` : `You have the right number of ${many}.`) + ` (Have ${have}, goal ${goal})`;
    };
    const R = shiftsOf(s), by = x => { const w = x && global.LMShift.words(x); return w ? `By shift: ${w}.` : ""; };
    const U = s.varShift < 0 ? promoOf(s) : [], A = !agmHeld(s) ? promoOf(s, false, "shift") : [];
    return [
      !s.gm.length ? "You need a GM. (Have 0, goal 1)" : "",
      !agmHeld(s) ? "You need an AGM. (Have 0, goal 1)" : "",
      A.length ? moveUpWords(A) : "",
      line(s.varShift, "shift manager", "shift managers", s.have.shift, s.target),
      by(R && R.shift),
      U.length ? moveUpWords(U) : "",
      line(s.varTeam, "team member", "team members", teamHas(s), s.T.team),
      by(R && R.tm),
    ].filter(Boolean).join("\n");
  }
  // "Maria (1.6 years) and James (1.4 years) have been here long enough to be considered."
  function moveUpWords(U) {
    const nm = p => `${p.name} (${fmtMo(tenureMo(p))})`, L = U.slice(0, 4).map(nm), more = U.length - L.length;
    const list = more ? L.join(", ") + ` and ${more} more` : L.length > 1 ? L.slice(0, -1).join(", ") + " and " + L[L.length - 1] : L[0];
    return `${list} ${U.length === 1 ? "has" : "have"} been here long enough to be considered.`;
  }
  /* ---------- who to consider promoting ----------
     A team member is flagged when their time with the company is past the 90th percentile for team members in the
     same business (Burger King, c-stores, ...), counted from the HR report's seniority date (or a hire date typed on
     the bench). LeadMi has no "started this position" date, so time with the company stands in for time in the job.
     An all-stores admin works the cutoff out from every store and saves it (config/promo_cutoff, numbers only), so
     GMs, DMs and Directors, who only see their own stores, use the same cutoff. */
  const PROMO = { live: null, saved: null, asked: false, wrote: "" }, PROMO_PCT = 90;
  // People to consider promoting into a store's open seats: team members into shift manager seats, shift managers into the AGM seat.
  const upCount = s => (s.varShift < 0 ? promoOf(s).length : 0) + (!agmHeld(s) ? promoOf(s, false, "shift").length : 0);
  const ROLE_WORD = { tm: "team members", shift: "shift managers" };   // a saved cutoff from another percentile is ignored until an all-stores admin replaces it
  const fmtMo = m => m >= 12 ? (m / 12).toFixed(1).replace(/\.0$/, "") + " years" : Math.round(m) + " months";
  const brandOf = num => { const n = (G.storeIndex() || {})[num]; const b = String((n && n.brand) || "bk").toLowerCase(); return /^(bk|burger)/.test(b) ? "bk" : /c-?store|car ?wash|^c$/.test(b) ? "cstore" : b; };
  function tenureMo(p) {
    const hr = !p.doc.hired && hrRec(p), h = p.doc.hired || (hr && hr.n) || "";
    return h ? monthsSince(h) : null;   // first punch alone is too short a history to count
  }
  // One cutoff per business and per role: team members against team members, shift managers against shift managers.
  function promoLive(M) {
    const cut = role => {
      const by = {};
      M.stores.concat(csModels()).forEach(st => st[role].forEach(p => { const m = tenureMo(p); if (m != null) (by[st.cs ? "cstore" : brandOf(st.num)] = by[st.cs ? "cstore" : brandOf(st.num)] || []).push(m); }));
      const out = {};
      Object.entries(by).forEach(([b, L]) => { if (L.length < 10) return; L.sort((x, y) => x - y); const i = PROMO_PCT / 100 * (L.length - 1), lo = Math.floor(i); out[b] = { m: Math.round((L[lo] + (L[Math.ceil(i)] - L[lo]) * (i - lo)) * 10) / 10, n: L.length }; });
      return out;
    };
    return { brands: cut("tm"), shift: cut("shift"), exp: expLive(M) };
  }
  /* Who counts as longest-serving for "Less experience on nights" (shifts.js): a percentile of the same job across every Burger King, worked out and saved
     along with the promotion cutoffs. -> { tm, shift } in months */
  function expLive(M) {
    if (!global.LMShift) return null;
    const by = role => M.stores.filter(s => brandOf(s.num) === "bk").flatMap(s => s[role].map(tenureMo)).filter(m => m != null), c = LMShift.cutoffs({ tm: by("tm"), shift: by("shift") });
    return c.tm == null && c.shift == null ? null : Object.assign({ pct: LMShift.EXP_PCT }, c);
  }
  const expCut = () => { const e = (PROMO.live || PROMO.saved || {}).exp; return e && global.LMShift && e.pct === LMShift.EXP_PCT ? e : null; };   // null: a cutoff from another percentile, or none saved yet
  function promoPrep(M) {
    const S = G.session(), all = typeof isAllAdmin === "function" && isAllAdmin() && S && !S._sim;
    if (all && M.stores.length) {
      PROMO.live = promoLive(M); PROMO.saved = PROMO.live;   // what everyone else reads (View as uses it too)
      const key = JSON.stringify(PROMO.live), FS = global.FS, csIn = !global.LMCStore || !LMCStore.known() || ((LM0().hrRows || []).length > 0);   // not before the HR report is in, or C-stores' cutoffs would be saved as missing
      if (csIn && (Object.keys(PROMO.live.brands).length || Object.keys(PROMO.live.shift).length) && key !== PROMO.wrote && FS && !BENCH.local) { PROMO.wrote = key; FS.setDoc(FS.doc(FS.db, "config", "promo_cutoff"), { brands: PROMO.live.brands, shift: PROMO.live.shift, exp: PROMO.live.exp, pct: PROMO_PCT, at: Date.now() }).catch(e => console.warn("promo cutoff", e)); }
    } else PROMO.live = null;
    if (!PROMO.asked && global.FS && !BENCH.local) {
      PROMO.asked = true;
      FS.getDoc(FS.doc(FS.db, "config", "promo_cutoff")).then(d => { if (d.exists() && d.data().pct === PROMO_PCT) { PROMO.saved = { brands: d.data().brands || {}, shift: d.data().shift || {}, exp: d.data().exp || null }; redrawSoon(); } }).catch(() => {});
    }
  }
  const isCs = num => !!(global.LMCStore && LMCStore.find(num)), LM0 = () => global.LM || {};
  function promoCut(num, role) { const b = isCs(num) ? "cstore" : brandOf(num), src = PROMO.live || PROMO.saved || {}; return ((role === "shift" ? src.shift : src.brands) || {})[b] || null; }
  // Who to consider promoting: high potential first, then the longest with the company. "No Promotion now" leaves them out (all: keep them).
  function promoOf(s, all, role) {
    role = role || "tm";
    const C = seesPromo() && promoCut(s.num, role); if (!C) return [];
    const hp = new Set(s.hipo || []);
    return s[role].filter(p => { const m = tenureMo(p); return m != null && m > C.m && (all || !p.doc.moveUpNo); })
      .sort((a, b) => hp.has(b) - hp.has(a) || tenureMo(b) - tenureMo(a));
  }
  function liveReady(fnum) {
    return Object.entries(BENCH.docs).filter(([id, d]) => d && d.fmStore === fnum && !id.startsWith("promo_") && !id.startsWith("target_") && /^(R|R1)$/.test(d.code || ""))
      .map(([, d]) => ({ name: titleName(d.name), code: d.code }));
  }

  // An average week of the last 6 vs BK Ideal per store (from the Labor Variance report; home.js loads it).
  const IDEAL = { key: "", data: {}, busy: false };
  function loadIdeal(nums) {
    nums = nums.slice().sort();   // the page sorts stores by need, which moves as goals load; the same stores in another order aren't a new list
    const key = nums.join(",") + "|" + ((((window.LeadMiSalesIndex || {}).varianceImport) || {}).at || "");
    if (IDEAL.key === key || IDEAL.busy || typeof window.LMIdealWeek !== "function") return;
    IDEAL.busy = true;
    window.LMIdealWeek(nums).then(d => { IDEAL.data = d || {}; IDEAL.key = ((((window.LeadMiSalesIndex || {}).varianceImport) || {}).at) ? nums.join(",") + "|" + window.LeadMiSalesIndex.varianceImport.at : key; IDEAL.busy = false; redrawSoon(); })
      .catch(() => { IDEAL.busy = false; IDEAL.key = key; });
  }
  window.addEventListener("leadmi-sales", () => { IDEAL.key = ""; });
  const idealFmt = iso => { const d = new Date(iso + "T00:00:00"); return isNaN(d) ? iso : d.toLocaleDateString(undefined, { month: "short", day: "numeric" }); };
  // Words, not just color: "5% over", "4% under", "on Ideal". The color is LMTone's (org.js), as on the Sales tab.
  // the hover on hours against BK Ideal
  function idealTip(w, who, more) {
    const p = Math.round(w.pct * 100), h = Math.abs(Math.round(w.dh));
    return `${p > 3 ? "Hours ran over" : p < -3 ? "Hours ran under" : "Hours were close to"} BK Ideal ${who ? "for " + who + " " : ""}from ${idealFmt(w.from)} to ${idealFmt(w.to)}.\nAn average week: ${Math.round(w.ah).toLocaleString()} hours worked vs ${Math.round(w.ih).toLocaleString()} BK Ideal hours. (${h} hours ${w.dh >= 0 ? "over" : "under"})${more ? "\n" + more : ""}\n${who || more ? "All together: " : ""}${LMTone.idealWhy(w.pct)}\n${LMTone.idealRule}`;
  }
  function idealCell(w, who, more) {
    if (!w || w.pct == null) return '<span class="stf-muted" title="No BK Labor Variance report loaded for this store">–</span>';
    const p = Math.round(w.pct * 100), t = idealTip(w, who, more);
    const a = ` class="stf-tp" data-rank="ideal" data-rankv="${w.pct}" tabindex="0" data-tip="${esc(t)}"`;
    return `<b style="color:var(${LMTone.ideal(w.pct) === "bad" ? "--bad,#b91c1c" : "--ok,#15803d"})"${a}>${p > 3 ? `▲ ${p}% over` : p < -3 ? `▼ ${-p}% under` : "✓ on Ideal"}</b>`;
  }
  function idealSum(list) {
    const ws = list.map(s => IDEAL.data[s.num]).filter(Boolean);
    if (!ws.length) return null;
    const ih = ws.reduce((a, w) => a + w.ih, 0), ah = ws.reduce((a, w) => a + w.ah, 0);
    return { from: ws[0].from, to: ws[0].to, ih, ah, dh: ah - ih, pct: ih ? ah / ih - 1 : null, n: ws.length };
  }

  /* Data arriving in the background (punches, bench notes, goals, suggestions) comes in bursts, and drawing for each piece made
     the page stutter after sign-in. These draws wait for a quarter second of quiet, 1.5 seconds at most. A click draws at once. */
  let soonT = 0, soonBy = 0;
  function redrawSoon() {
    const now = Date.now(); if (!soonBy) soonBy = now + 1500;
    clearTimeout(soonT); soonT = setTimeout(() => { soonBy = 0; rerenderLast(); }, Math.max(0, Math.min(250, soonBy - now)));
  }
  // An opened C-store is the same on every tab (LMOrg.csView), so its board can be on screen outside Bench Plan.
  let csMount = null;
  const csShown = () => csMount && csMount.isConnected && csMount.offsetParent && !(lastMount && lastMount.container.contains(csMount)) ? csMount : null;
  const typing = el => { const a = document.activeElement; return !!(a && el.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)); };
  function rerenderLast() {
    const cs = csShown(); if (cs) LMOrg.csView(cs);
    if (!lastMount) return;
    if (DRAG.on) { pendingRender = true; return; }
    if (typing(lastMount.container)) { pendingRender = true; return; }
    render(lastMount.container, lastMount.LM);
  }
  // A filter the user just changed applies at once (rerenderLast waits while a field has focus, which held back dropdown changes).
  function renderNow(src) {
    const cs = csShown(); if (cs) { if (document.activeElement && cs.contains(document.activeElement)) document.activeElement.blur(); LMOrg.csView(cs); }
    if (!lastMount) return;
    pendingRender = false;
    const act = src && src.dataset && src.dataset.act, pf = src && src.dataset && src.dataset.pf;
    render(lastMount.container, lastMount.LM);
    const x = act ? lastMount.container.querySelector(`[data-act="${act}"]`) : pf ? lastMount.container.querySelector(`[data-pf="${pf}"]`) : null;
    if (x) x.focus({ preventScroll: true });
  }
  function startBench() {
    if (BENCH.unsub || BENCH.local) return;
    if (global.LMGm && LMGm.on()) return;   // a C-store GM's page has no codes or high potential, and firestore.rules keeps these from them
    // nothing is downloaded before sign-in (crew phones on the sign-in page never need the bench)
    if (global.LeadMiReadScope && global.LeadMiReadScope() === undefined) {
      if (!BENCH.waiting) { BENCH.waiting = true; global.addEventListener("leadmi-scope", function go() { if (global.LeadMiReadScope() === undefined) return; global.removeEventListener("leadmi-scope", go); BENCH.waiting = false; startBench(); }); }
      return;
    }
    const FS = global.FS;
    if (!FS) {
      // no Firestore on this page (or not ready yet): keep edits in this browser until it is
      try { BENCH.docs = JSON.parse(localStorage.getItem(LOCAL_BENCH)) || {}; } catch (e) { BENCH.docs = {}; }
      BENCH.loaded = true; BENCH.local = true; benchChanged();
      global.addEventListener("firebase-ready", () => { BENCH.local = false; startBench(); }, { once: true });
      return;
    }
    // cached in this browser; Firestore only sends what changed (fsync.js)
    // people limited to some stores read only those stores' bench docs (fmStore)
    const sc = global.LeadMiReadScope ? global.LeadMiReadScope() : null;
    BENCH.scopeKey = sc ? sc.join(",") : "all";
    if (!BENCH.onScope) { BENCH.onScope = true; global.addEventListener("leadmi-scope", () => {   // someone else signed in, or their stores changed
      const s = global.LeadMiReadScope ? global.LeadMiReadScope() : null, k = s === undefined ? "none" : s ? s.join(",") : "all";
      if (!BENCH.unsub || k === BENCH.scopeKey) return;
      BENCH.unsub(); BENCH.unsub = null; BENCH.docs = {}; BENCH.loaded = false; benchChanged();
      startBench();
    }); }
    // FSync.watch can call back right away from this browser's copy, and that callback renders, which calls startBench
    // again: mark the watch as started first so that doesn't start a second one (and a third, until the stack runs out).
    const w = {}; BENCH.unsub = () => { w.stop = true; if (w.u) w.u(); };
    w.u = global.FSync.watch("bench", d => {
      BENCH.docs = d; BENCH.loaded = true; BENCH.err = ""; benchChanged(); redrawSoon();
      realignBench(); realignCs();
    }, err => { BENCH.err = err && err.message || String(err); BENCH.loaded = true; rerenderLast(); }, sc ? { field: "fmStore", values: sc } : null);
    if (w.stop && w.u) w.u();   // stopped (scope changed) while it was starting
  }
  /* A bench doc says which store it belongs to (fmStore), and that decides who can read it. When someone changes
     store, an admin's browser moves their doc along, so the new store's managers see it and the old store's don't. */
  let realigning = false;
  async function realignBench() {
    const LM = global.LM, FS = global.FS;
    if (realigning || !FS || BENCH.local || !BENCH.loaded || !(typeof isAdmin === "function" && isAdmin()) || !LM || !LM.people || !Object.keys(LM.people).length) return;
    const moves = Object.entries(BENCH.docs).filter(([id, d]) => {
      const p = LM.people[id]; if (!p || p.status === "inactive" || !p.store) return false;
      const s = fmNumOf(p.store); return s && LM.stores && LM.stores[s] && s !== String(d.fmStore || "");
    });
    if (!moves.length) return;
    realigning = true;
    try {
      for (let i = 0; i < moves.length; i += 400) {
        const b = FS.writeBatch(FS.db); moves.slice(i, i + 400).forEach(([id]) => b.set(FS.doc(FS.db, "bench", id), { fmStore: fmNumOf(LM.people[id].store), updatedAt: Date.now() }, { merge: true })); await b.commit();
      }
      await global.FSync.markMoved("bench");
    } catch (e) { console.warn("bench stores", e); } finally { realigning = false; }
  }
  // A C-store person's doc has the store's code in its id, so when they change store it's written again under the new one.
  let csMoving = false;
  async function realignCs() {
    const FS = global.FS, C = global.LMCStore, S = G.session();
    if (csMoving || !FS || BENCH.local || !BENCH.loaded || !C || !S || S._sim || !(typeof isAllAdmin === "function" && isAllAdmin()) || !(LM0().hrRows || []).length) return;
    const mv = C.moves(BENCH.docs).slice(0, 200); if (!mv.length) return;
    csMoving = true;
    try {
      const b = FS.writeBatch(FS.db);
      mv.forEach(m => { b.set(FS.doc(FS.db, "bench", m.to), Object.assign({}, BENCH.docs[m.from], { fmStore: m.code, updatedAt: Date.now() })); b.delete(FS.doc(FS.db, "bench", m.from)); });
      await b.commit(); await global.FSync.markDeleted("bench", mv.map(m => m.from));
    } catch (e) { console.warn("C-store bench", e); } finally { csMoving = false; }
  }
  global.addEventListener("leadmi-data", realignBench); global.addEventListener("leadmi-data", realignCs); global.addEventListener("leadmi-comments", redrawSoon);
  let goalT = 0; global.addEventListener("leadmi-goals", () => { clearTimeout(goalT); goalT = setTimeout(() => { redrawSoon(); benchChanged(); }, 300); });   // LeadMi's people counts arrived: redraw, and let the closer-to-home list rebuild
  // Other tabs (People & Certs) read and write the same bench docs, e.g. the high potential flag, through window.LMBench.
  function benchChanged() { try { global.dispatchEvent(new Event("leadmi-bench")); } catch (e) {} }
  // High potential is one flag shared with People & Certs: hipo true/false, or the older section "hipo" / an R–MIT code.
  function isHipo(d) { d = d || {}; return d.hipo === true || (d.hipo !== false && (d.section === "hipo" || (!d.section && /^(R|R1|R2|MIT)$/.test(d.code || "")))); }
  async function saveDoc(id, data, del) {
    const prev = BENCH.docs[id];
    if (del) delete BENCH.docs[id]; else BENCH.docs[id] = Object.assign({}, prev || {}, data);
    benchChanged();
    const FS = global.FS;
    if (!FS || BENCH.local) { try { localStorage.setItem(LOCAL_BENCH, JSON.stringify(BENCH.docs)); } catch (e) {} return; }
    try {
      if (del) { await FS.deleteDoc(FS.doc(FS.db, "bench", id)); await global.FSync.markDeleted("bench", [id]); }
      else await FS.setDoc(FS.doc(FS.db, "bench", id), Object.assign({}, data, { updatedAt: Date.now() }), { merge: true });
    } catch (err) {
      if (prev) BENCH.docs[id] = prev; else delete BENCH.docs[id];
      benchChanged();
      BENCH.err = "Couldn't save: " + (err && err.message || err) + (/permission/i.test(String(err && err.message)) ? " (publish firestore.rules so the bench collection is allowed)" : "");
      rerenderLast();
    }
  }
  const stamp = () => ({ by: G.editor(), at: Date.now() });
  // High potential: who set it and when, and which box the person is in (the database rules let a GM flag anyone but the GM).
  const hipoStamp = (on, lvl) => { const S = G.session() || {}; let C = null; try { C = typeof CLAIMS !== "undefined" ? CLAIMS : null; } catch (e) {} return { hipo: on, hipoBy: (C && C.lmEmail) || S.email || G.editor(), hipoName: G.editor(), hipoAt: Date.now(), hipoLvl: lvl || "tm" }; };
  // Who may flag someone without being an editor: GMs anyone below GM, DMs and Directors anyone on their stores' benches.
  const lvlIn = (s, eid) => ["gm", "agm", "shift", "tm"].find(k => s[k].some(p => p.eid === eid)) || "tm";
  function canFlag(sec) {
    if (G.canEdit()) return true;
    const v = viewer();
    return v === "gm" ? sec !== "gm" : v === "dm" || v === "do";
  }

  // Everyone currently at each FindMi store, from the saved roster history (or the punches as a fallback)
  function peopleByStore(LM) {
    const out = {}, P = (LM && LM.people) || {};
    const ents = Object.entries(P);
    if (ents.length) {
      ents.forEach(([eid, p]) => {
        if (p.status === "inactive") return;
        const s = fmNumOf(p.store);
        (out[s] || (out[s] = [])).push({ eid, name: titleName(p.name), role: p.role || "Crew", firstSeen: p.firstSeen || "", rate: LM.rateOf ? LM.rateOf(eid) : null, lastSeen: p.lastSeen || "" });
      });
      return out;
    }
    const punches = (LM && LM.punches) || [];
    if (!punches.length) return out;
    const last = punches.reduce((m, p) => p.date > m ? p.date : m, "");
    const cutoff = isoDay(new Date(last + "T00:00:00").getTime() - 30 * 864e5);
    const agg = {};
    punches.forEach(p => {
      const a = agg[p.empId] || (agg[p.empId] = { eid: p.empId, name: titleName((p.first || "") + " " + (p.last || "")), first: p.date, last: p.date, byStore: {}, byRole: {} });
      if (p.date < a.first) a.first = p.date; if (p.date > a.last) a.last = p.date;
      if (p.date >= cutoff) { a.byStore[p.store] = (a.byStore[p.store] || 0) + (+p.hours || 0); a.byRole[p.role] = (a.byRole[p.role] || 0) + (+p.hours || 0); }
    });
    Object.values(agg).forEach(a => {
      const st = Object.entries(a.byStore).sort((x, y) => y[1] - x[1])[0]; if (!st) return;
      const role = Object.entries(a.byRole).sort((x, y) => y[1] - x[1])[0][0];
      const s = fmNumOf(st[0]);
      (out[s] || (out[s] = [])).push({ eid: a.eid, name: a.name, role, firstSeen: a.first, rate: LM.rateOf ? LM.rateOf(a.eid) : null, lastSeen: a.last });
    });
    return out;
  }

  const ghostId = (num, name) => "fm_" + num + "_" + idName(name).replace(/ /g, "_");   // a FindMi manager with no punches at the store
  const tenth = v => Math.round(v * 10) / 10, whole = v => Math.sign(v) * Math.floor(Math.abs(v) + 0.4999) || 0;   // exactly half a person isn't a hire
  function benchModel(LM) {
    const fm = findmiStores(LM && LM.findmi), lmStores = (LM && LM.stores) || {};
    const byStore = peopleByStore(LM);
    const nums = new Set([...Object.keys(lmStores), ...Object.keys(byStore)]);
    if (!Object.keys(lmStores).length) Object.keys(fm).forEach(n => { if (byStore[n]) nums.add(n); });
    const imports = (LM && LM.imports) || [];
    const trackFrom = imports.length ? imports.reduce((m, x) => !m || x.from < m ? x.from : m, "") : (LM && LM.range && LM.range.from) || "";
    const stores = [];
    nums.forEach(num => {
      if (!num || !inScope(num)) return;
      const lmS = lmStores[num], fmS = fm[num];
      const pool = (byStore[num] || []).slice();
      if (!lmS && !fmS && !pool.length) return;
      const take = name => { const i = pool.findIndex(p => samePerson(p.name, name)); return i >= 0 ? pool.splice(i, 1)[0] : null; };
      const gm = [], agm = [], shift = [], hipo = [], tm = [];
      const fmSeen = [];
      (fmS ? fmS.managers : []).forEach(m => {
        if (fmSeen.some(n => samePerson(n, m.name))) return;   // FindMi lists the same manager twice (e.g. as GM and AGM): one tile
        fmSeen.push(m.name);
        const t = String(m.title || "").toUpperCase(), hit = take(m.name);
        const rec = hit ? Object.assign({}, hit, { fmName: m.name }) : { eid: ghostId(num, m.name), name: titleName(m.name), role: "Mgmt Salary", ghost: true };
        rec.title = /AGM|ASSIST/.test(t) ? "AGM" : "GM"; if (/train/i.test(m.title || "")) rec.train = true;
        (rec.title === "AGM" ? agm : gm).push(rec);
      });
      pool.forEach(p => {
        const d = BENCH.docs[p.eid] || {};
        if (MGR_ROLES[p.role]) { p.title = "Shift Manager"; if (MGR_ROLES[p.role] === "sal") p.salaried = true; shift.push(p); }
        else { p.title = "Team Member"; tm.push(p); }
      });
      const byName = (a, b) => a.name.localeCompare(b.name);
      shift.sort((a, b) => (a.salaried === b.salaried ? 0 : a.salaried ? -1 : 1) || byName(a, b)); tm.sort(byName);
      // Everyone's box comes from FindMi and the punches only. A "slot" saved by an old drag is ignored (jobs change in the
      // HR system, not here), so a later promotion in the punches still moves them. "slotOrder" still sorts each box.
      // High Potential is a flag that also lists them in the HiPo box.
      const secs = { gm, agm, shift, tm }, placed = { gm: [], agm: [], shift: [], tm: [] };
      Object.entries(secs).forEach(([k, list]) => list.forEach(p => placed[k].push(p)));
      const ord = p => { const o = (BENCH.docs[p.eid] || {}).slotOrder; return typeof o === "number" ? o : Infinity; };
      Object.values(placed).forEach(list => list.sort((a, b) => ord(a) === ord(b) ? 0 : ord(a) - ord(b)));
      gm.length = agm.length = shift.length = tm.length = 0;
      gm.push(...placed.gm); agm.push(...placed.agm); shift.push(...placed.shift); tm.push(...placed.tm);
      const all = [...gm, ...agm, ...shift, ...tm];
      all.forEach(p => { p.doc = BENCH.docs[p.eid] || {}; });
      fillHipo({ gm, agm, shift, hipo, people: all });
      const T = storeTargets(num, LM), target = T.shift;
      const counts = {}; CODES.forEach(c => counts[c] = 0);
      all.forEach(p => { const c = shownCode(p.doc); if (counts[c] != null) counts[c]++; });
      const candidates = [...shift, ...tm].filter(p => /^(R|R1|R2)$/.test(p.doc.code || "")).length;
      const name = (lmS && String(lmS.name || "").replace(/\s*·?\s*#\s*\d+\s*$/, "").trim()) || (fmS && fmS.fullName.replace(/burger\s*king|#?\s*\d{3,6}/gi, "").replace(/[-•\s]+$|^[-•\s]+/g, "").trim()) || ("Store " + num);
      const dm = (lmS && lmS.dmName) || (fmS && fmS.dmNames.join(", ")) || "No District Manager";
      const doName = (lmS && lmS.doName) || "";
      // No punches at all (only FindMi names, or nobody): there's nothing to measure, so the store isn't "short" anything.
      const noPunch = !all.some(p => !p.ghost);
      stores.push({ num, name, dm, doName, gm, agm, shift, hipo, tm, T, target: noPunch && T.src.shift === "default" ? 0 : target, noPunch, counts, candidates, people: all });
      // Someone who works at several stores counts at each by their share of hours (floaters.js), so what a store has can be a part
      // number. The gap stays whole people, to the nearest one: a small share neither makes a hire nor hides one.
      const s = stores[stores.length - 1], F = global.LMFloat, add = F ? F.adds(s) : { shift: 0, tm: 0 }, sum = (L, x) => tenth(L.reduce((a, p) => a + (F ? F.share(p.eid, num) : 1), x));
      s.have = { shift: sum(shift, add.shift), team: sum(tm.concat(agm), add.tm) };
      s.varShift = noPunch ? 0 : whole(s.have.shift - target); s.varTeam = noPunch ? 0 : whole(s.have.team - T.team); s.variance = s.varShift + s.varTeam;
    });
    // Within each District Manager, the stores that need the most help come first.
    stores.sort((a, b) => a.dm.localeCompare(b.dm) || need(b) - need(a) || a.name.localeCompare(b.name));
    return { stores, trackFrom, hasPeople: Object.keys(byStore).length > 0 };
  }

  function fillHipo({ gm, agm, shift, hipo, people }) {
    // Managers count as high potential only when someone flags them; team members also by the older section / code rule.
    const hord = p => typeof p.doc.hipoOrder === "number" ? p.doc.hipoOrder : Infinity;
    // once per person, even if they show up twice (two punch IDs, or FindMi and the punches spell them differently)
    people.filter(p => p.doc.hipo === true || (!gm.includes(p) && !agm.includes(p) && !shift.includes(p) && isHipo(p.doc)))
      .forEach(p => { if (!hipo.some(q => q.eid === p.eid || samePerson(q.name, p.name))) hipo.push(p); });
    hipo.sort((a, b) => hord(a) - hord(b) || 0);
    // A store login doesn't see whether its GM is flagged (that's for their DM and up).
    if (viewer() === "gm" && !(typeof isAdmin === "function" && isAdmin())) { for (let i = hipo.length - 1; i >= 0; i--) if (gm.includes(hipo[i])) hipo.splice(i, 1); }
  }
  /* A C-store in the shape of a Burger King on this page, so both use the same boxes, cards and drawer. People and jobs come from the HR report
     (cstore.js). There are no goals or open seats until C-stores have rules of their own. */
  const CS_BOX = { "General Manager": "gm", "Assistant General Manager": "agm", "Shift Manager": "shift", "Team Member": "tm" };
  function csModel(code) {
    const C = global.LMCStore, r = C.find(code) || {}, s = { cs: true, num: code, name: r.name || code, dm: r.dm || "No District Manager", gm: [], agm: [], shift: [], tm: [], other: [], hipo: [], T: { src: {} }, counts: {} };
    s.people = C.roster(code).map(x => ({ cs: true, eid: x.id, name: x.name, role: x.job, hr: x.row, doc: BENCH.docs[x.id] || {} }));
    s.people.forEach(p => s[CS_BOX[p.role] || "other"].push(p));
    const ord = p => typeof p.doc.slotOrder === "number" ? p.doc.slotOrder : Infinity;
    ["gm", "agm", "shift", "tm", "other"].forEach(k => s[k].sort((a, b) => ord(a) === ord(b) ? 0 : ord(a) - ord(b)));
    fillHipo(s);
    CODES.forEach(c => { s.counts[c] = s.people.filter(p => p.doc.code === c).length; });
    s.have = { shift: s.shift.length, team: s.tm.length };
    return s;
  }
  const csModels = () => global.LMCStore ? LMCStore.all().map(r => csModel(r.code)) : [];   // every C-store, for the promotion cutoffs
  const csUp = s => promoOf(s).map(p => ({ p, s, box: "tm" })).concat(promoOf(s, false, "shift").map(p => ({ p, s, box: "shift" })));
  function csPrep() {   // an all-stores admin's own cutoffs, on a tab that doesn't work out Burger King's
    const S = G.session();
    if (!PROMO.live && typeof isAllAdmin === "function" && isAllAdmin() && S && !S._sim && !BENCH.csLive && (LM0().hrRows || []).length) { BENCH.csLive = true; promoPrep(benchModel(LM0())); }
    else if (!PROMO.asked) promoPrep({ stores: [] });
  }

  // How badly a store needs people: an open GM seat outranks an open AGM seat, which outranks shift and crew gaps.
  function need(s) { return (s.gm.length ? 0 : 1000) + (agmHeld(s) ? 0 : 500) + shortOf(s); }
  // People to hire, the same count as the store's badge: extra team members don't cover missing shift managers.
  // A store with two GMs and no AGM: the second GM holds the AGM seat, so there's no AGM to hire or promote into.
  function agmHeld(s) { return s.agm.length > 0 || s.gm.length >= 2; }
  function shortOf(s) { return Math.max(0, -s.varShift) + Math.max(0, -s.varTeam); }
  // Who is looking: a GM sees their store, a DM their district, a DO all of their districts, office roles everything.
  function viewer() {
    const S = G.session(), r = S && S.role;
    return r === "manager" ? "gm" : r === "coach" ? "dm" : r === "director" ? "do" : "all";
  }
  // Promotions are for District Managers and up: a GM never sees who to consider, who's ready to move up, or the readiness codes.
  const seesPromo = () => viewer() !== "gm", READY_CODE = /^(R|R1|R2)$/;
  const shownCode = d => d.code && (seesPromo() || !READY_CODE.test(d.code)) ? d.code : "";
  // One row per District Manager, for DOs and the office: where are the open seats?
  // Bench as an org chart, like People & Certs: tiles with a summary; click one and what's under it drops down.
  const NODO = "No Director of Operations";
  function benchAgg(list) {
    const sum = f => list.reduce((a, s) => a + f(s), 0);
    return { n: list.length, gmOpen: sum(s => s.gm.length ? 0 : 1), agmOpen: sum(s => agmHeld(s) ? 0 : 1), shift: tenth(sum(s => s.have.shift)), target: sum(s => s.target), hire: sum(shortOf), ready: sum(s => s.counts.R + s.counts.R1), risk: sum(s => s.counts.AR), ideal: idealSum(list), clock: clockOut(list), promo: sum(upCount), near: nearOf(list).length };
  }
  // Salaried managers with no punches in 3 or more of the latest 6 weeks (clockin.js). Empty for anyone who doesn't see it.
  function clockOut(list) { const C = global.LMClock; return C && C.canSee() ? C.outAt(list.map(s => s.num)) : []; }
  const clockPill = (l, T) => l.length ? `<span class="pill bad stf-tp" data-rank="out" data-rankv="${l.length}" data-rank0 tabindex="0" data-tip="${esc(T)}">${global.LMClock.kinds(l)} not clocking in</span>` : "";
  const turnPill = num => global.LMTurnover ? LMTurnover.bk(num) : "";   // people who left, from punches (turnover.js)
  const habits = (f, ...a) => global.LMHabits ? LMHabits[f](...a) : "";   // how well people clock in and out (habits.js)
  const leads = (f, ...a) => global.LMShiftLead ? LMShiftLead[f](...a) : "";   // shifts with no manager (shiftlead.js)
  // Who could work closer to home (closer.js; admins, District Managers and Directors only)
  const homeOn = () => !!(global.LMHome && LMHome.who());
  const nearOf = list => homeOn() ? LMHome.listFrom(new Set(list.map(s => s.num))) : [];
  // for the chart without the shared ladder (orgChart): a Director's card there leaves alerts to the District Managers
  const benchFor = (n, list) => Object.assign(benchAgg(list), n.kind === "dm" ? {} : { clock: [], up: true });
  const unevenAt = s => { if (s._ex === undefined) s._ex = s && global.LMShift ? LMShift.exper(s, tenureMo, expCut()) : null; return s._ex; };   // experience mostly on one shift
  // a District Manager's, Director's or the company's card, and the same opened (dmcard.js). C-stores under a Director count on the lines they have.
  function cardRows(n, byNum, a, T, open) {
    if (!global.LMDmCard) return `<div class="stf-pills">${aggPills(a, T)}</div>`;
    const D = LMDmCard, list = n.stores.map(x => byNum[x.num]).filter(Boolean), w = a.ideal && a.ideal.pct != null ? a.ideal : null, off = w ? Math.round(w.pct * 100) : 0;
    const R = D.shared(Object.assign({}, n, { stores: n.all || n.stores }), num => byNum[num] ? unevenAt(byNum[num]) : null), idea = (v, text, k) => v ? { text: `${v} ${text}`, tip: T[k] } : null;
    const seats = [a.gmOpen ? `${a.gmOpen} GM${a.gmOpen === 1 ? "" : "s"}` : "", a.agmOpen ? `${a.agmOpen} AGM${a.agmOpen === 1 ? "" : "s"}` : ""].filter(Boolean), at = f => list.filter(f).length, by = f => D.byStores(at(f), list.length), open1 = s => !s.gm.length || !agmHeld(s), out1 = s => clockOut([s]).length;
    R.hire = list.length ? { grade: D.byHire(a.hire, a.n), note: a.hire ? a.hire === 1 ? "1 person" : `${a.hire} people` : "", v: a.hire, why: a.hire ? `${D.byHire(a.hire, a.n) === "poor" ? "Poor" : "Medium"}: ${a.hire} ${a.hire === 1 ? "person" : "people"} to hire, about ${tenth(a.hire / a.n)} a store.` : "", tip: T.hire } : null;
    R.seats = list.length ? { grade: by(open1), why: D.why(at(open1), list.length, "an open GM or AGM seat"), note: seats.join(", "), v: a.gmOpen * 1.001 + a.agmOpen, tip: seats.length ? [T.gm, T.agm].filter(Boolean).join("\n") : "Every store has a GM and an AGM." } : null;
    R.out = global.LMClock && LMClock.canSee() && LMClock.result() ? { grade: by(out1), why: D.why(at(out1), list.length, LMClock.WHAT), note: LMClock.kinds(a.clock), v: a.clock.length, tip: a.clock.length ? T.clock : "Every salaried GM and AGM is clocking in." } : null;
    R.hours = w ? { grade: LMTone.idealGrade(w.pct), why: `${{ good: "Good", medium: "Medium", poor: "Poor" }[LMTone.idealGrade(w.pct)]}: hours are ${off ? `${Math.abs(off)}% ${off > 0 ? "over" : "under"}` : "on"} BK Ideal, ${idealFmt(w.from)} to ${idealFmt(w.to)}.`, note: off > 3 ? `${off}% over Ideal` : off < -3 ? `${-off}% under Ideal` : "on Ideal", v: Math.abs(off), tip: `An average week: ${Math.round(w.ah).toLocaleString()} hours worked, ${Math.round(w.ih).toLocaleString()} BK Ideal.${T.ideal ? "\n" + T.ideal : ""}` } : null;
    R.staff = list.length ? { note: `${a.shift}, goal ${a.target}`, v: a.target ? a.shift / a.target : null, tip: T.shift } : null;
    return D.html(R, n.kind === "dm" ? [idea(a.risk, "at risk", "risk"), idea(a.ready, "ready to move up", "ready"), idea(a.promo, "to consider promoting", "promo"), idea(a.near, "closer to home", "near")] : [], open);
  }
  function aggPills(a, T) {
    if (a.up) return ""; T = T || {};
    const P = (c, t, k) => `<span class="pill ${c}${T[k] ? " stf-tp" : ""}"${T[k] ? ` tabindex="0" data-tip="${esc(T[k])}"` : ""}>${t}</span>`;
    return [clockPill(a.clock || [], T.clock || `${LMClock.RULE}.`), a.gmOpen ? P("bad", `⚠ ${a.gmOpen} GM open`, "gm") : "", a.agmOpen ? P("bad", `⚠ ${a.agmOpen} AGM open`, "agm") : "", a.hire ? P("bad", `Hire ${a.hire}`, "hire") : P("ok", "✓ Full", "hire"), a.ready ? P("ok", `${a.ready} ready`, "ready") : "", a.risk ? P("bad", `${a.risk} at risk`, "risk") : "", a.promo ? P("ok", `⬆ ${a.promo} to consider promoting`, "promo") : "", a.near ? P("lmhome", `📍 ${a.near} closer to home`, "near") : ""].join("");
  }
  /* Hover tips for a District Manager's, Director's or the company's card: each number broken down one level
     (by store, by District Manager, by Director), worst first, in plain words. */
  function benchTips(n, byNum, a) {
    const L = g => g.stores.map(x => byNum[x.num]).filter(Boolean), sum = (g, f) => L(g).reduce((t, s) => t + f(s), 0);
    const atDm = n.kind === "dm", pl = (k, w) => `${k} ${w}${k === 1 ? "" : "s"}`;
    const seat = (k, t) => LMOrg.tipLines(n, g => { const o = g.stores.filter(x => byNum[x.num] && !k(byNum[x.num])); return o.length ? { v: o.length, t: atDm ? "" : LMOrg.nums(o) } : null; },
      `${t} needed:`);
    const hireLine = g => { const sh = sum(g, s => Math.max(0, -s.varShift)), tm = sum(g, s => Math.max(0, -s.varTeam)), up = sum(g, upCount); return sh + tm ? { v: sh + tm, t: [sh ? pl(sh, "shift manager") : "", tm ? pl(tm, "team member") : ""].filter(Boolean).join(", ") + (atDm ? "" : ` at ${LMOrg.nums(L(g).filter(shortOf))}`) + (up ? ` (${up} to consider promoting)` : "") } : null; };
    const T = a.up ? {} : {
      gm: a.gmOpen ? seat(s => s.gm.length, "GM") : "",
      agm: a.agmOpen ? seat(agmHeld, "AGM") : "",
      hire: a.hire ? LMOrg.tipLines(n, hireLine)
        : "Every store has the people it needs.",
      ready: a.ready ? LMOrg.tipLines(n, g => { const r = sum(g, s => s.counts.R + s.counts.R1); return r ? { v: r, t: `${r} ready` } : null; }, "Ready to move up now or within a month:", "") : "",
      promo: a.promo ? LMOrg.tipLines(n, g => { const r = sum(g, upCount); return r ? { v: r, t: `${r} to consider promoting` } : null; }, `With us longer than ${PROMO_PCT}% of their peers, with an open seat above them at their own store:`, "Open Bench Plan and click \"Consider promoting\" for the names.") : "",
      near: a.near ? LMOrg.tipLines(n, g => { const r = nearOf(L(g)).length; return r ? { v: r, t: `${r} could work closer to home` } : null; }, `Live ${LMHome.MIN}+ miles closer to a store that's short in their job:`, "Open Bench Plan and click \"Could work closer to home\" for the names.") : "",
      risk: a.risk ? LMOrg.tipLines(n, g => { const r = sum(g, s => s.counts.AR); return r ? { v: r, t: `${r} at risk` } : null; }, "At risk of leaving. Talk with them this week:", "") : "",
    };
    const C = global.LMClock;
    if (a.clock.length) T.clock = LMOrg.tipLines(n, g => { const o = L(g).flatMap(s => clockOut([s]).map(e => `${titleName(e.name)} (${e.title}${atDm ? "" : `, #${s.num}`})`)); return o.length ? { v: o.length, t: o.join(", ") } : null; });
    // shift managers: each store (or group) against its goal, short ones first
    const rows = LMOrg.groups(n).map(g => ({ name: g.name, have: tenth(sum(g, s => s.have.shift)), goal: sum(g, s => s.target), short: sum(g, s => Math.max(0, -s.varShift)), extra: sum(g, s => Math.max(0, s.varShift)) })).filter(r => r.goal || r.have);
    const sm = [].concat(rows.sort((x, y) => y.short - x.short || x.extra - y.extra || x.name.localeCompare(y.name)).slice(0, 8)
      .map(r => `• ${r.name}: ${r.have} of ${r.goal}${r.short || r.extra ? ` (${[r.short ? r.short + " short" : "", r.extra ? r.extra + " extra" : ""].filter(Boolean).join(", ")})` : ""}`));
    if (rows.length > 8) sm.push(`• and ${rows.length - 8} more`);
    const sh = rows.filter(r => r.short), ex = rows.filter(r => r.extra).sort((x, y) => y.extra - x.extra);
    if (atDm && sh.length && ex.length && sh[0] !== ex[0]) sm.push(`${ex[0].name} has ${ex[0].extra} extra and ${sh[0].name} is ${sh[0].short} short. Moving ${Math.min(ex[0].extra, sh[0].short) === 1 ? "one" : Math.min(ex[0].extra, sh[0].short)} over would help both.`);
    T.shift = sm.join("\n");
    // labor vs BK Ideal: the stores (or groups) furthest off
    const off = LMOrg.groups(n).map(g => ({ name: g.name, w: idealSum(L(g)) })).filter(r => r.w && r.w.pct != null).sort((x, y) => Math.abs(y.w.pct) - Math.abs(x.w.pct));
    T.ideal = off.length > 1 ? ["Furthest from BK Ideal:"].concat(off.slice(0, 4).map(r => { const p = Math.round(r.w.pct * 100); return `• ${r.name}: ${p > 0 ? p + "% over" : p < 0 ? -p + "% under" : "on Ideal"}`; })).join("\n") : "";
    return T;
  }
  function orgLeaf(kind, label, name, sub, a, attrs, sel) {
    return `<div class="leaf stf-leaf ${sel ? "sel" : ""}" tabindex="0" role="button" ${attrs}>
      <div class="lh"><span class="kind ${kind}">${label}</span><div class="grow"><div class="ttl">${esc(name)}</div></div></div>
      <div class="sub">${sub}</div>
      <div class="stf-pills">${aggPills(a)}</div>
      <div class="foot"><span>Shift managers ${a.shift}/${a.target}</span><span>${a.ideal ? idealCell(a.ideal) : ""}</span></div></div>`;
  }
  function storeLeaf(s, sel) {
    const who = (arr, t) => arr.length ? esc(arr.map(p => p.name).join(", ")) : `<b style="color:var(--bad,#b91c1c)">⚠ ${t} open</b>`;
    return `<div class="leaf stf-leaf ${sel ? "sel" : ""}" tabindex="0" role="button" data-bnum="${esc(s.num)}" aria-expanded="${sel}">
      <div class="lh"><span class="kind store">Store</span><div class="grow"><div class="ttl">${esc(s.name)} <span class="stf-muted" style="font-weight:600">#${esc(s.num)}</span></div></div></div>
      <div class="sub">GM ${who(s.gm, "GM")}<br>AGM ${who(s.agm, "AGM")}</div>
      <div class="foot"><span>Shift managers ${s.have.shift}/${s.noPunch && s.T.src.shift === "default" ? "–" : s.target} · team ${s.have.team}/${s.T.team != null && !(s.noPunch && s.T.src.team === "default") ? s.T.team : "–"}</span><span>${storeGap(s)}</span></div>
      ${s.counts.R + s.counts.R1 || s.counts.AR || IDEAL.data[s.num] ? `<div class="foot"><span>${s.counts.R + s.counts.R1 ? `${s.counts.R + s.counts.R1} ready` : ""}${s.counts.AR ? ` · <span class="c-bad">${s.counts.AR} at risk</span>` : ""}</span><span>${IDEAL.data[s.num] ? idealCell(IDEAL.data[s.num]) : ""}</span></div>` : ""}</div>`;
  }
  function orgChart(M, who, sel) {
    const doOf = s => s.doName || NODO;
    const dos = [...new Set(M.stores.map(doOf))].sort((a, b) => (a === NODO) - (b === NODO) || a.localeCompare(b));
    const fDm = state.bdm, fDo = fDm ? doOf(M.stores.find(s => s.dm === fDm) || {}) : (who === "all" ? state.bdo : dos[0]);
    const anc = [], ancPill = (k, l, n, attr) => `<div class="anc" tabindex="0" role="button" ${attr}><span class="kind ${k}">${l}</span>${esc(n)}</div>`;
    let focus, kids;
    if (fDm) {
      const list = M.stores.filter(s => s.dm === fDm);
      if (who === "all") anc.push(ancPill("vp", "All", "All Directors", 'data-orgtop'));
      if (who === "all" || who === "do") anc.push(ancPill("do", "DO", fDo, `data-dopick="${esc(fDo)}"`));
      focus = { kind: "dm", label: "DM", name: fDm, sub: `${list.length} store${list.length === 1 ? "" : "s"}`, a: benchAgg(list) };
      kids = list.map(s => storeLeaf(s, sel && sel.num === s.num)).join("");
    } else if (fDo) {
      const list = M.stores.filter(s => doOf(s) === fDo), dms = [...new Set(list.map(s => s.dm))];
      if (who === "all") anc.push(ancPill("vp", "All", "All Directors", 'data-orgtop'));
      focus = { kind: "do", label: "DO", name: fDo, sub: `${dms.length} District Manager${dms.length === 1 ? "" : "s"} · ${list.length} stores`, a: benchFor({ kind: "do" }, list) };
      kids = dms.map(d => ({ d, L: list.filter(s => s.dm === d) })).sort((x, y) => { const a = benchAgg(x.L), b = benchAgg(y.L); return (b.gmOpen * 1000 + b.agmOpen * 500 + b.hire) - (a.gmOpen * 1000 + a.agmOpen * 500 + a.hire) || x.d.localeCompare(y.d); })
        .map(({ d, L }) => orgLeaf("dm", "DM", d, `${L.length} store${L.length === 1 ? "" : "s"}`, benchAgg(L), `data-dmpick="${esc(d)}"`)).join("");
    } else {
      focus = { kind: "vp", label: "All", name: "All Directors", sub: `${dos.length} Directors of Operations · ${M.stores.length} stores`, a: benchFor({ kind: "all" }, M.stores) };
      kids = dos.map(d => { const L = M.stores.filter(s => doOf(s) === d), n = new Set(L.map(s => s.dm)).size; return orgLeaf("do", "DO", d, `${n} District Manager${n === 1 ? "" : "s"} · ${L.length} stores`, benchFor({ kind: "do" }, L), `data-dopick="${esc(d)}"`); }).join("");
    }
    const f = focus;
    return `<div class="chart stf-org">${anc.length ? `<div class="ancestors">${anc.join('<div class="anc-link"></div>')}</div>` : ""}
      <div class="focus"><div class="fh"><span class="kind ${f.kind}">${f.label}</span><div class="grow"><div class="ttl">${esc(f.name)}</div><div class="sub">${f.sub}</div></div></div>
        <div class="fm"><div class="stf-pills">${aggPills(f.a)}</div><span class="sub">Shift managers ${f.a.shift}/${f.a.target}${f.a.ideal ? " · " + idealCell(f.a.ideal) : ""}</span></div></div>
      <div class="stem"></div><div class="roots-wrap"><div class="roots">${kids || '<div class="empty">Nothing here.</div>'}</div></div>
      ${sel && fDm ? `<div class="stf-sheetdrop">${benchSheet(sel, M)}</div>` : ""}</div>`;
  }

  // Bench on the shared ladder (org.js): the same levels, cards and order as Certifications, Sales and Closer stores.
  const orgReady = () => !!(global.LMOrg && LMOrg.stores().length);
  function benchLadder(M, sel) {
    const byNum = {}; M.stores.forEach(s => { byNum[s.num] = s; });
    const listOf = n => n.stores.map(x => byNum[x.num]).filter(Boolean);
    return LMOrg.chart({ leafClass: "stf-leaf",
      card: n => {
        if (n.kind !== "store") { const a = benchAgg(listOf(n)), T = benchTips(n, byNum, a); return cardRows(n, byNum, a, T); }
        const st = byNum[n.num]; if (!st) return `<div class="sub stf-muted">No punches yet</div>`;
        const who = (arr, t) => arr.length ? esc(arr.map(p => p.name).join(", ")) : `<b style="color:var(--bad,#b91c1c)">⚠ ${t} open</b>`;
        const co = clockOut([st]), see = !!(global.LMClock && LMClock.canSee()), w = IDEAL.data[st.num], off = w && w.pct != null ? Math.round(w.pct * 100) : 0;
        return `<div class="sub org-who">GM ${who(st.gm, "GM")}<br>AGM ${who(st.agm, "AGM")}<span hidden data-rank="seats" data-rankv="${(st.gm.length ? 0 : 1.001) + (agmHeld(st) ? 0 : 1)}"></span></div>
          ${LMDmCard.lines([["Hire", hireBadge(st)], see && ["Manager punches", LMClock.result() ? outBadge(co.length, co.some(e => e.title === "GM"), co.map(e => `${titleName(e.name)} (${e.title}): ${LMClock.lastTxt(e)}`).join("\n")) : ""], see && ["Team punches", habits("bare", st.num)], ["Turnover", LMOrg.bare(turnPill(st.num), "Turnover ")], ["Shifts", leads("line", st.num)],
            ["Hours", w && w.pct != null ? LMDmCard.badge(off > 3 ? `${off}% over Ideal` : off < -3 ? `${-off}% under Ideal` : "On Ideal", LMTone.ideal(w.pct), idealTip(w), "ideal", w.pct) : ""], seesPromo() && ["Promote", promoBadge(upCount(st), varianceTip(st))]].filter(Boolean))}
          <div class="foot"><span><span data-rank="shift">Shift managers ${st.have.shift}/${st.noPunch && st.T.src.shift === "default" ? "–" : st.target}</span> · <span data-rank="team">team ${st.have.team}/${st.T.team != null && !(st.noPunch && st.T.src.team === "default") ? st.T.team : "–"}</span></span></div>${moreLine(st.counts.R + st.counts.R1, st.counts.AR)}`;
      },
      focus: f => { const a = benchAgg(listOf(f)), T = benchTips(f, byNum, a); return cardRows(f, byNum, a, T, true); },
      chip: n => { const st = byNum[n.num]; if (!st) return ""; return !st.gm.length ? '<span class="c-bad">GM open</span>' : !agmHeld(st) ? '<span class="c-bad">AGM open</span>' : shortOf(st) ? `<span class="c-bad">Hire ${shortOf(st)}</span>` : '<span class="c-ok">✓</span>'; },
      panel: n => sel ? benchSheet(sel, M) : `<div class="org-ph"><span class="kind store">Store</span><span class="ttl">${esc(n.name)} <span class="org-num">#${esc(n.num)}</span></span></div><div class="empty">Nobody has punched at this store yet.</div>`,
    });
  }

  function dmSummary(M) {
    const by = {};
    M.stores.forEach(s => { (by[s.dm] = by[s.dm] || { dm: s.dm, doName: s.doName, list: [] }).list.push(s); });
    const rows = Object.values(by).map(g => {
      const L = g.list, sum = f => L.reduce((a, s) => a + f(s), 0);
      return Object.assign(g, { n: L.length, gmOpen: sum(s => s.gm.length ? 0 : 1), agmOpen: sum(s => agmHeld(s) ? 0 : 1), shift: tenth(sum(s => s.have.shift)), target: sum(s => s.target), hire: sum(shortOf), ready: sum(s => s.counts.R + s.counts.R1), risk: sum(s => s.counts.AR) });
    });
    if (rows.length < 2) return "";
    rows.sort((a, b) => (b.gmOpen * 1000 + b.agmOpen * 500 + b.hire) - (a.gmOpen * 1000 + a.agmOpen * 500 + a.hire) || a.dm.localeCompare(b.dm));
    const byDo = viewer() === "all" && rows.some(r => r.doName);
    const cell = (v, bad) => v ? `<b${bad ? ' style="color:var(--bad,#b91c1c)"' : ""}>${bad ? "⚠ " : ""}${v}</b>` : '<span class="stf-muted">✓ 0</span>';
    const open = r => state.bdm === r.dm;
    const line = r => `<tr class="stf-row stf-dmrow ${open(r) ? "sel" : ""}" data-dmpick="${esc(r.dm)}" aria-expanded="${open(r)}" title="${open(r) ? "Click to close" : `Click to see ${esc(r.dm)}'s stores`}">
        <td><b><span class="stf-caret" aria-hidden="true">${open(r) ? "▾" : "▸"}</span> ${esc(r.dm)}</b></td><td class="n">${r.n}</td><td class="n">${cell(r.gmOpen, 1)}</td><td class="n">${cell(r.agmOpen, 1)}</td>
        <td class="n"><b>${r.shift}</b><span class="stf-goal">goal ${r.target}</span></td><td class="n">${gapCell(-r.hire, `${r.hire} people to hire across ${r.n} stores`)}</td><td class="n">${idealCell(idealSum(r.list), r.list.filter(s => IDEAL.data[s.num]).length + " of " + r.n + " stores")}</td>
        <td class="n">${r.ready ? `<b>${r.ready}</b>` : '<span class="stf-muted">0</span>'}</td><td class="n">${r.risk ? `<b>${r.risk}</b>` : '<span class="stf-muted">0</span>'}</td></tr>${open(r) ? `<tr class="stf-exp"><td colspan="9">${benchRollup(M, true)}</td></tr>` : ""}`;
    let body = "";
    if (byDo) {
      const dos = [...new Set(rows.map(r => r.doName || "No Director of Operations"))].sort();
      dos.forEach(d => { body += `<tr class="stf-dm"><td colspan="9">Director of Operations: ${esc(d)}</td></tr>` + rows.filter(r => (r.doName || "No Director of Operations") === d).map(line).join(""); });
    } else body = rows.map(line).join("");
    return `<div class="stf-panel"><div class="stf-sec" style="padding-bottom:0;border-bottom:0"><h4><span>By District Manager · most open seats first</span><span>Click a District Manager to open their stores</span></h4></div><div class="stf-wide"><table class="stf-dmt"><thead><tr><th>District Manager</th><th class="n">Stores</th><th class="n">GM seats open</th><th class="n">AGM seats open</th><th class="n">Shift managers</th><th class="n">To hire</th><th class="n" title="Last full week, all of the DM's stores together: hours worked vs BK Ideal hours">Labor vs BK Ideal</th><th class="n" title="Coded R or R1">Ready now / ≤1 mo</th><th class="n" title="Coded AR">At risk</th></tr></thead><tbody>${body}</tbody></table></div></div>`;
  }

  const money = v => v == null || v === "" || isNaN(+v) ? "" : "$" + (+v).toFixed(2);
  // What a person earns, or null when this person may not see it (canSeePay, index.html) or there's none on file: { r: hourly rate } from RTI payroll or { y: annual salary } from the HR report.
  // A salaried person's old hourly rate from before a promotion doesn't count once there's a salary.
  function payFor(p, num) {
    if (!(typeof canSeePay === "function" && canSeePay())) return null;
    if (p.cs) return p.hr.r > 0 ? { r: p.hr.r } : p.hr.y > 0 ? { y: p.hr.y } : null;
    const hr = hrRec(Object.assign({}, p, { store: num })), y = hr && hr.y > 0 ? { y: hr.y } : null, r = +p.rate > 0 ? { r: +p.rate } : null;
    return p.ghost || /salar/i.test(p.role || "") ? y || r : r || y;
  }
  const payWords = x => !x ? "" : x.y ? `$${Math.round(x.y).toLocaleString("en-US")} a year` : money(x.r) + "/hr";
  const hrRec = p => p.cs ? p.hr : (window.LMHR && LMHR.loaded() && LMHR.find(p.eid, p.fmName || p.name, p.store || "")) || null;
  const monthsSince = iso => { if (!iso) return null; const d = new Date(iso + "T00:00:00"), n = new Date(); return Math.max(0, (n - d) / (864e5 * 30.44)); };
  const fmtLong = iso => { if (!iso) return ""; const d = new Date(iso + "T00:00:00"); return isNaN(d) ? iso : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }); };
  function codePill(c) { return c ? `<span class="pill ${CODE_PILL[c] || "na"}" title="${esc(CODE_LABEL[c] || c)}">${esc(c)}</span>` : `<span class="stf-muted">—</span>`; }
  function hireCell(p, trackFrom) {
    const hr = !p.doc.hired && hrRec(p);
    if (hr && hr.n) return `<span tabindex="0" data-tip="${esc(LMHR.tip(hr))}">${esc(fmtLong(hr.n))} <span class="stf-muted">(HR report)</span></span>`;
    const h = p.doc.hired || p.firstSeen || "";
    if (!h) return '<span class="stf-muted">—</span>';
    if (!p.doc.hired && trackFrom && h <= trackFrom) return `<span class="stf-muted" title="On the roster since tracking started; enter the real hire date">before ${esc(fmtLong(trackFrom))}</span>`;
    return p.doc.hired ? esc(fmtLong(h)) : `<span class="stf-muted" title="No hire date entered; this is the first punch on file">first punch ${esc(fmtLong(h))}</span>`;
  }

  // The names behind "Consider promoting" and "Could work closer to home". A name opens that person in their store.
  const BOXW = { gm: "GM", agm: "AGM", shift: "Shift manager", tm: "Team member" };
  function peopleList(k, L) {
    const go = (num, eid, name) => `<button type="button" class="who" data-goto="${esc(num + "|" + eid)}">${esc(name)}</button>`;
    const where = s => `${esc(s.name)} #${esc(s.num)}`;
    let body;
    if (!L.length) body = `<div class="stf-empty">Nobody right now.</div>`;
    else if (k === "promo") body = L.map(({ p, s, box }) => `<div class="r">${go(s.num, p.eid, p.name)}<span class="sub">${BOXW[box]} at ${where(s)}${(m => m == null ? "" : ` · with us ${m >= 12 ? (m / 12).toFixed(1) + " years" : Math.round(m) + " months"}`)(tenureMo(p))}</span><span class="pill ok">⬆ to ${box === "tm" ? "shift manager" : "AGM"}</span></div>`).join("");
    else {
      const row = r => { const s = { name: LMHome.fromName(r).replace(/^\S+ #\d+ /, ""), num: r.from };
        return `<div class="r">${go(r.from, r.e, r.n)}<span class="sub">${BOXW[r.p]} at ${where(s)}</span><span class="pill ${r.k === "grow" ? "ok" : "lmhome"} stf-tp" tabindex="0" data-tip="${esc(LMHome.personTip(r))}">${r.k === "grow" ? "⬆" : "📍"} ${esc(LMHome.badgeText(r))}</span>${r.spare && r.of > r.spare ? `<span class="pill na stf-tp" tabindex="0" data-tip="${esc(`Their store can spare ${r.spare}, and ${r.of} there could move. Pick who.`)}">store can spare ${r.spare} of ${r.of}</span>` : ""}</div>`; };
      const g = L.filter(r => r.k === "grow"), side = L.filter(r => r.k !== "grow");
      body = [[g, "A step up at another store (no room at theirs)"], [side, "Same job, closer to home"]].filter(x => x[0].length).map(([x, h]) => `<h3>${h} (${x.length})</h3>${x.map(row).join("")}`).join("");
    }
    return `<div class="stf-panel stf-plist" role="region" aria-label="${k === "promo" ? "Consider promoting" : "Could work closer to home"}">${body}</div>`;
  }
  // Stat cards on the Bench plan double as filters for the store list.
  const BF = {
    gm: { txt: "a GM seat open", fn: s => !s.gm.length },
    agm: { txt: "an AGM seat open", fn: s => !agmHeld(s) },
    shift: { txt: "shift managers to hire", fn: s => s.varShift < 0 },
    ready: { txt: "someone coded R or R1", fn: s => s.counts.R + s.counts.R1 > 0 },
    risk: { txt: "someone coded AR (at risk)", fn: s => s.counts.AR > 0 },
  };
  function benchRollup(M, inline) {
    let st = state.hereNums ? M.stores.filter(s => state.hereNums.has(s.num)) : state.bdm ? M.stores.filter(s => s.dm === state.bdm) : M.stores;
    if (state.bf) st = st.filter(BF[state.bf].fn);
    const q = state.bq.toLowerCase();
    const rows = q ? st.filter(s => (s.name + " " + s.num + " " + s.dm + " " + s.people.map(p => p.name).join(" ")).toLowerCase().includes(q)) : st;
    if (!rows.length) return `<div class="stf-empty">${M.hasPeople ? (state.bf ? `No stores with ${esc(BF[state.bf].txt)}${state.bdm || q ? " match" : ""}.` : "No stores match.") : "Import time punches on the Labor tab to build the bench plan."}</div>`;
    const sum = (list, f) => list.reduce((a, s) => a + f(s), 0);
    const nameCell = list => list.length ? list.map(p => `${esc(p.name)}${p.doc.code ? " " + codePill(p.doc.code) : ""}`).join("<br>") : '<span style="color:var(--bad,#b91c1c);font-weight:700">Open</span>';
    let h = `<div class="${inline ? "stf-inl" : "stf-scroll"}"><table><thead><tr><th>Store</th><th>GM</th><th>AGM</th><th class="n">Shift mgrs</th><th class="n">To hire${tip("How many people each store still needs to hire to reach its goals.\nHover a number to see shift managers and team members.")}</th><th class="n" title="Last full week: hours worked vs BK Ideal hours, from the BK Labor Variance report">Labor vs BK Ideal</th><th class="n">Team</th>${["R", "R1", "R2", "MIT", "AR"].map(c => `<th class="n" title="${esc(CODE_LABEL[c])}">${c}</th>`).join("")}<th class="n" title="Shift managers and team members coded R, R1 or R2">Candidates</th></tr></thead><tbody>`;
    let last = null;
    rows.forEach(s => {
      if (s.dm !== last && !inline) {
        last = s.dm; const g = rows.filter(x => x.dm === s.dm);
        const v = -sum(g, shortOf);
        h += `<tr class="stf-dm"><td colspan="14">District Manager: ${esc(s.dm)} <span class="stf-muted" style="font-weight:600">· ${g.length} store${g.length === 1 ? "" : "s"} · ${(o => o ? `${o} GM seat${o === 1 ? "" : "s"} open` : "all GM seats filled")(g.length - sum(g, x => Math.min(1, x.gm.length)))} · ${v < 0 ? `hire ${-v} in total` : "fully staffed"} · ${sum(g, x => x.candidates)} candidates</span></td></tr>`;
      }
      h += `<tr class="stf-row stf-brow ${state.bsel === s.num ? "sel" : ""}" data-bnum="${esc(s.num)}">
        <td><b>${esc(s.name)}</b> <span class="stf-muted">#${esc(s.num)}</span></td>
        <td>${nameCell(s.gm)}</td><td>${nameCell(s.agm)}</td>
        <td class="n"><b>${s.have.shift}</b>${tgt(Object.assign({}, s.T, { shift: s.target }), "shift")}</td>
        <td class="n">${storeGap(s)}</td>
        <td class="n">${idealCell(IDEAL.data[s.num])}</td>
        <td class="n"><b>${s.have.team}</b>${tgt(s.T, "team")}</td>
        ${["R", "R1", "R2", "MIT", "AR"].map(c => `<td class="n">${s.counts[c] ? `<b>${s.counts[c]}</b>` : '<span class="stf-muted">0</span>'}</td>`).join("")}
        <td class="n">${s.candidates ? `<b>${s.candidates}</b>` : '<span class="stf-muted">0</span>'}</td></tr>`;
    });
    return h + "</tbody></table></div>";
  }

  // Hour-by-hour coverage for the open store's sheet. compute() covers every store, so it's kept for a short while.
  let COV = null;
  global.addEventListener("leadmi-data", () => { COV = null; });
  function coverageFor(LM) {
    if (!COV || COV.LM !== LM || Date.now() - COV.at > 60000) COV = { LM, at: Date.now(), res: compute(LM, {}) };
    return COV.res;
  }
  // Hours with no manager, and hours that can't tell. r: a store, or several added up (covAgg)
  function gapPill(r, unit, what, none) {
    if (!r.hasPunches) return `<span class="pill na">No punches in these dates</span>`;
    const u = n => (n === 1 ? unit : unit + "s") + (r.gapWk ? " a week" : ""), m = r.maybeHours, why = [r.gapWk ? "An average week of the latest 6 full weeks." : "", r.gapRed ? "" : r.gapFew ? "Fewer than 4 weeks of punches, too few to judge." : r.plan ? "Red starts at a quarter of the days short." : "Red starts at 5% of the hours people are on the clock."].filter(Boolean).join("\n");
    return (r.gapHours ? `<span class="pill ${r.gapRed ? "bad" : "na"} stf-tp" data-rank="gap" data-rankv="${r.gapHours}" tabindex="0" data-tip="${esc(why)}">${r.gapHours.toLocaleString()} ${u(r.gapHours)} ${what}</span>` : m ? "" : `<span class="pill ok" data-rank="gap" data-rankv="0">${none}</span>`)
      + (m ? `<span class="pill na stf-tp" tabindex="0" data-tip="${esc(MAYBE)}">${m.toLocaleString()} ${u(m)} can't tell</span>` : "");
  }
  const MAYBE = "It looks like no manager was on, but one may have been: clock times are missing or look auto-filled, or a manager in FindMi has no punches.";
  function covTile(s) {
    const res = lastMount && lastMount.LM ? coverageFor(lastMount.LM) : null, r = res && res.rows.find(x => x.num === s.num || fmNumOf(x.num) === s.num);
    return r ? covBox(r, res) : "";
  }
  // The same box on an opened C-store (cstore.js), from the hours saved with its turnover numbers
  function csCover(code) {
    const x = global.LMShiftLead ? LMShiftLead.cover(code) : null; if (!x) return "";
    return covBox({ num: code, hasPunches: true, gapHours: x.gap, maybeHours: x.maybe, gapRed: x.red, gapFew: x.few, gapWk: true, plan: x.plan, gapByDowHour: x.byDowHour, heat: x.heat }, { hFrom: x.from, hTo: x.to, hWeeks: x.weeks });
  }
  function covBox(r, res) {
    const when = res.hFrom ? `${fmtDay(res.hFrom)} – ${fmtDay(res.hTo)}${res.hWeeks ? ` (${res.hWeeks} week${res.hWeeks === 1 ? "" : "s"})` : ""}` : "", pill = gapPill(r, "hour", r.plan ? "short on manager hours" : "with crew and no manager", r.plan ? "✓ Manager hours met" : "A manager on every hour");
    return `<details class="stf-covtile" data-covtile ${state.covOpen || state.view === "coverage" ? "open" : ""}><summary><span class="car">▸</span><b>Hour-by-hour coverage</b>${pill}<span class="stf-note">${esc(when)}</span><span class="grow"></span></summary>
      <div class="stf-covbody">${heatInner(r, res)}</div></details>`;
  }
  // What this store needs, first thing on its sheet: short and bold, the why on hover.
  function sheetActions(s) {
    if (!global.LMOrg) return "";
    const n = (k, w) => `${k} ${w}${k === 1 ? "" : "s"}`, ready = s.counts.R + s.counts.R1;
    const wait = s.T.counting ? { text: "Counting the goal…", tone: "info", tip: "LeadMi is still loading sales, punches or HR for this store." } : null;
    return LMOrg.lines([
      ["Open seats", [
        !s.gm.length ? { text: "⚠ Hire a GM", tip: `Nobody holds the GM seat in FindMi.\nHire${seesPromo() ? " or promote" : ""} a GM.` } : null,
        !agmHeld(s) ? { text: "⚠ Hire an AGM", tip: `Nobody holds the AGM seat in FindMi.\nHire${seesPromo() ? " or promote" : ""} an AGM.` } : null], "✓ None"],
      ["Shift managers", [wait,
        s.varShift < 0 && !s.T.counting ? { text: `Hire ${n(-s.varShift, "shift manager")}${(w => w ? `: ${w}` : "")(splitWords(s, "shift"))}`, tip: `You should have ${-s.varShift} more shift manager${s.varShift === -1 ? "" : "s"}. (Have ${s.have.shift}, goal ${s.target})${splitWhy(s, "shift")}` } : null], "✓ Full"],
      ["Team members", [wait,
        s.varTeam < 0 && !s.T.counting ? { text: `Hire ${n(-s.varTeam, "team member")}${(w => w ? `: ${w}` : "")(splitWords(s, "tm"))}`, tone: "bad", tip: `You should have ${-s.varTeam} more team member${s.varTeam === -1 ? "" : "s"}. (Have ${teamHas(s)}, goal ${s.T.team})${splitWhy(s, "tm")}` } : null], "✓ Full"],
      ["People", [
        s.counts.AR ? { text: `${s.counts.AR} at risk`, tone: "warn", tip: "People coded AR may leave soon.\nCheck in with them this week." } : null,
        ready ? { text: `${ready} ready to move up`, tone: "ok", tip: "People coded R (ready now) or R1 (ready within a month).\nPlan their next step." } : null,
        (P => P.length && s.varShift < 0 ? { text: `⬆ ${P.length} to consider promoting`, tone: "info", tip: `For the open shift manager seat${s.varShift < -1 ? "s" : ""}:\n${moveUpWords(P)}\nThey've been with us longer than ${PROMO_PCT}% of team members. (Over ${fmtMo(promoCut(s.num).m)})` } : null)(promoOf(s)),
        (P => P.length && !agmHeld(s) ? { text: `⬆ ${P.length} to consider for AGM`, tone: "info", tip: `For the open AGM seat:\n${moveUpWords(P)}\nThey've been with us longer than ${PROMO_PCT}% of shift managers. (Over ${fmtMo(promoCut(s.num, "shift").m)})` } : null)(promoOf(s, false, "shift"))]],
      ["Shifts", [...(shiftsOf(s) ? LMShift.chips(shiftsOf(s)) : []), leads("pill", s.num, true)]],
      ["Turnover", [LMOrg.bare(turnPill(s.num), "Turnover ")]],
      ["Team punches", [LMOrg.bare(habits("pill", s.num, true), "Team punches: ")]],
    ]);
  }
  function benchSheet(s, M) {
    if (!s) return "";
    const edit = G.canEdit();
    const mgrNames = [...s.gm, ...s.agm, ...s.shift].map(p => p.name);
    const listId = "stf-mentors-" + s.num;
    const tenure = p => {
      const hr = !p.doc.hired && hrRec(p), h = p.doc.hired || (hr && hr.n) || p.firstSeen || "", mo = monthsSince(h);
      return mo == null ? "" : (mo < 1 ? "new" : (p.doc.hired || hr ? "" : "about ") + (mo >= 12 ? (mo / 12).toFixed(1) + " years" : mo.toFixed(0) + (Math.round(mo) === 1 ? " month" : " months")));
    };
    const hipoSet = new Set(s.hipo), promoSet = new Set(promoOf(s, true).concat(promoOf(s, true, "shift"))), canMu = !G.session() || !G.session()._sim ? canFlag("tm") : false;
    // Past the cutoff with no open seat above them here: where they could step up instead (closer.js), or why nowhere.
    // GMs don't see other stores or home ZIPs, so they get only the first line.
    const upWhere = (p, sec) => {
      if (s.cs) return "";   // C-stores have no goals yet, so there's no telling which seats are open
      if (sec !== "tm" && sec !== "shift" || (sec === "tm" ? s.varShift < 0 : !agmHeld(s))) return "";
      const seat = sec === "tm" ? "shift manager" : "AGM";
      if (!(global.LMHome && LMHome.who())) return `\nNo open ${seat} seat at this store right now.`;
      const r = LMHome.personRow(p.eid, p.name, s.num);
      if (r && r.k === "grow") return "\n" + LMHome.growLines(r).join("\n");
      const goal = sec === "tm" ? s.T.team : s.target, v = sec === "tm" ? s.varTeam : s.varShift, w = sec === "tm" ? "team member" : "shift manager";
      if (!(v > 0)) return `\nNo open ${seat} seat here, and ${s.name} can't spare a ${w} right now (has ${Math.round((goal + v) * 10) / 10}, needs ${goal}).`;
      const hr = global.LMHR && LMHR.loaded() ? LMHR.find(p.eid, p.name, s.num) : undefined;
      if (hr !== undefined && !(hr && hr.z && typeof zipLL === "function" && zipLL(hr.z))) return `\nNo open ${seat} seat here. We don't have a usable home ZIP for them, so we can't look nearby.`;
      const far = hr && typeof milesLL === "function" && typeof storeLL === "function" && storeIndex[s.num] && storeLL(storeIndex[s.num]) ? milesLL(zipLL(hr.z), storeLL(storeIndex[s.num])) : 0;
      if (far >= LMHome.FAR && !(global.LMAddr && LMAddr.ok(p.eid, hr.z, s.num))) return `\nNo open ${seat} seat here. Their home ZIP is ${Math.round(far)} miles away, so we wait for someone to confirm the address (Settings → Home ZIPs).`;
      return `\nNo open ${seat} seat here, or at a store within ${LMHome.GROW} miles of their home.`;
    };
    const csTags = p => (global.LMFloat ? LMFloat.badge(p.eid, p, s.num) : "") + (global.LMCsTeam ? LMCsTeam.clockPill(s, p) : "") + (global.LMAuto ? LMAuto.csPill(s.num, p.hr.l, p.hr.f) : "") + habits("csPerson", s.num, p.hr.l, p.hr.f);
    const who = p => ({ eid: p.eid, name: p.name, store: s.num, gm: s.gm.includes(p) });   // comments.js
    const tile = (p, sec) => {
      const said = LMComments.last(who(p)), d = p.doc, copy = sec === "hipo", hp = hipoSet.has(p), pay = payFor(p, s.num), sub = [tenure(p)].filter(Boolean).map(esc).map(x => `<span>${x}</span>`).join("") + (pay && global.LMCStore ? LMCStore.payOf(pay) : "") + (!copy && s.cs ? (global.LMCsTeam ? LMCsTeam.shiftTag(s.num, p) : "") : !copy && global.LMShift && (sec === "tm" || sec === "shift") ? LMShift.tag(p.eid, s.num) : "");
      const tags = [promoSet.has(p) && !copy ? (d.moveUpNo
        ? `<span class="pill na stf-mu"${canMu ? ` role="button" data-mu="${esc(p.eid)}"` : ""} tabindex="0" data-tip="${esc(`Marked No Promotion now${d.moveUpName ? " by " + d.moveUpName : ""}.${canMu ? "\nClick to undo." : ""}`)}">No Promotion now</span>`
        : `<span class="pill ok stf-mu"${canMu ? ` role="button" data-mu="${esc(p.eid)}"` : ""} tabindex="0" data-tip="${esc(`This employee has been with us longer than ${PROMO_PCT}% of ${s.cs ? "C-store " : ""}${ROLE_WORD[sec] || "team members"}.${upWhere(p, sec)}${canMu ? "\nNot a fit right now? Click to switch to No Promotion now." : ""}`)}">⬆ Consider Promoting?</span>`) : "", s.cs ? (copy ? "" : csTags(p)) : [!copy && global.LMFloat ? LMFloat.badge(p.eid, p, s.num) : "", !copy && global.LMHome ? LMHome.personBadge(p.eid, p.name, s.num) : "", (!copy && global.LMClock && LMClock.tilePill(s.num, p)) || (p.ghost ? '<span class="pill info" title="FindMi lists this manager, but they have no punches at this store">no punches</span>' : ""), !copy && global.LMAuto ? LMAuto.bkPill(p.eid) : "", !copy ? habits("bkPerson", s.num, p.eid) : "", p.salaried && !(pay && pay.y) ? '<span class="pill na" title="Salaried punches; FindMi doesn\'t list them as GM or AGM here">salaried</span>' : "", p.train ? '<span class="pill train">training</span>' : "", p.moved && !copy ? `<span class="pill info" title="Moved here from ${esc(SLOT_NAME[p.moved])}">moved</span>` : ""].join(""), copy ? `<span class="pill na">${esc(SLOT_TITLE[secOf(p)] || p.role || "")}</span>` : hp ? '<span class="pill stf-hp" title="Also in High Potential">★ HiPo</span>' : ""].join("");
      return `<div class="stf-tile ${edit ? "can" : ""} ${copy ? "hp-copy" : ""} c-${esc(shownCode(d))} ${state.bpick === p.eid ? "pick" : ""}" tabindex="0" role="button" aria-label="${esc(p.name)}${shownCode(d) ? ", " + esc(CODE_LABEL[d.code] || d.code) : ""}. ${edit ? "Press Enter to edit, Alt and an arrow key to change the order." : "Press Enter for details."}" data-eid="${esc(p.eid)}" data-name="${esc(p.name)}" data-role="${esc(p.role || "")}" data-sec="${sec}"${copy ? " data-copy" : ""}${!s.cs && !copy && promoSet.has(p) && !d.moveUpNo && (sec === "tm" ? s.varShift < 0 : sec === "shift" ? !s.agm.length : false) ? ` data-up="${sec === "tm" ? "shift" : "agm"}"` : ""}>
        <div class="nm"><span>${esc(p.name)}</span>${shownCode(d) ? codePill(d.code) : ""}</div>
        <div class="sub">${sub}${tags}</div>
        ${said ? `<div class="mt" title="${esc(said)}">${esc(said)}</div>` : d.mentor ? `<div class="mt">Mentor: ${esc(d.mentor)}</div>` : ""}</div>`;
    };
    // What-ifs: a faded, dashed name in the box someone was dragged to. Not a tile, so it's never counted, saved or dragged.
    const wi = whatIfs(s.num);
    Object.keys(wi).forEach(eid => { if (!s.people.some(p => p.eid === eid)) delete wi[eid]; });
    const whatIfTiles = k => Object.entries(wi).filter(([, sec]) => sec === k).map(([eid]) => {
      const p = s.people.find(x => x.eid === eid);
      return `<div class="stf-whatif" data-whatif="${esc(eid)}" tabindex="0" data-tip="${esc(`What-if only: ${p.name} is still in ${SLOT_NAME[secOf(p)] || "their box"}.\nNothing was saved, and it's gone when you reload.\nChange jobs in the HR system.`)}">
        <div class="nm">${esc(p.name)}</div><div class="sub">What-if · not saved</div>
        <button type="button" class="x" data-unwhatif="${esc(eid)}" aria-label="Clear the what-if for ${esc(p.name)}">×</button></div>`;
    }).join("");
    const nWi = Object.keys(wi).length;
    // One box per spot. Open seats (dashed) show how many people the box is short of its target.
    const team = s.have.team;
    const bucket = (k, title, list, have, tk, note) => {
      const target = tk == null ? null : tk === "shift" ? s.target : T[tk], src = tk == null ? null : T.src[tk];
      // Two GMs and no AGM: the second GM holds the AGM seat, so the GM box isn't "extra" and the AGM box isn't open.
      const cov = !s.cs && !s.agm.length && s.gm.length >= 2 ? (k === "gm" ? -1 : k === "agm" ? 1 : 0) : 0;
      const v = target == null ? null : k === "shift" ? s.varShift : k === "tm" ? s.varTeam : have + cov - target;
      const badge = v == null ? "" : v < 0 ? `<span class="stf-badge bad">⚠ Hire ${-v}</span>` : v > 0 ? `<span class="stf-badge over">${v} extra</span>` : `<span class="stf-badge ok">✓ Full</span>`;
      const seats = v != null && v < 0 ? Array.from({ length: Math.min(-v, 12) }, () => `<div class="stf-seat need">Open seat</div>`).join("") : "";
      // people whose main store is another one but who work here too (floaters.js)
      const fl = global.LMFloat && (k === "shift" || k === "tm") ? LMFloat.tiles(s, k, num => M.stores.some(x => x.num === num) || s.cs && LMCStore.rows().some(r => r.code === num)) : { n: 0, html: "" }, sp = !s.cs && global.LMFloat && (k === "shift" || k === "tm") ? LMFloat.splitTip(s, k) : null;
      const covBy = k === "agm" && cov > 0 ? s.gm[s.gm.length - 1] : null;
      const empty = covBy ? `<div class="stf-seat stf-tp" tabindex="0" data-tip="${esc(`This store has two GMs and no AGM, so ${covBy.name} covers the AGM seat.`)}">Covered by ${esc(covBy.name)} (GM)</div>`
        : !list.length && !seats && !fl.n ? `<div class="stf-seat">${edit ? (k === "hipo" ? `<span class="tmtip" tabindex="0" data-tip="Drag someone here to flag them as high potential.\nThey stay in their own box too.">Drag here to flag</span>` : "Nobody here yet") : "Nobody here yet"}</div>` : "";
      return `<section class="stf-bk ${k}" data-bk="${k}"><header><span class="n">${title}</span>
        <span class="c">${have + Math.max(0, cov)}${target == null ? "" : tgt(Object.assign({}, T, { shift: s.target }), tk)}${note ? ` <span class="stf-muted" style="font-weight:600;font-size:.72rem">${note}</span>` : ""}${sp && sp.n ? ` <span class="stf-goal stf-tp" tabindex="0" data-tip="${esc(sp.tip)}">⇄ ${sp.n} floater${sp.n === 1 ? "" : "s"}</span>` : ""}</span>${badge}${v != null && v < 0 && global.LMHome ? LMHome.seatPill(s.num, k) : ""}</header>
        <div class="stf-tiles">${list.map(p => tile(p, k)).join("")}${fl.html}${whatIfTiles(k)}${seats}${empty}</div></section>`;
    };
    const pick = state.bpick && s.people.find(p => p.eid === state.bpick);
    function secOf(p) { return ["gm", "agm", "shift", "tm"].find(k => s[k].includes(p)); }
    const drawer = p => {
      const d = p.doc, sec = secOf(p), box = { gm: "GM", agm: "AGM", shift: "Shift", tm: "Team" };
      const hrD = !d.hired && hrRec(p);   // the HR report date shows in the box until someone types over it (it's only saved when edited)
      const val = (f, html) => edit ? html : `<div>${esc(d[f] || "") || '<span class="stf-muted">—</span>'}</div>`;
      return `<div class="stf-drawer" role="dialog" aria-label="${esc(p.name)}" data-eid="${esc(p.eid)}" data-name="${esc(p.name)}" data-role="${esc(p.role || "")}">
        <div class="stf-bar" style="align-items:flex-start"><div class="grow"><h3>${esc(p.name)}</h3><div class="stf-note">${esc([SLOT_NAME[sec], tenure(p), payWords(payFor(p, s.num)), s.cs && sec ? "" : p.role].filter(Boolean).join(" · "))}</div></div><button class="btn xs" data-act="bpclose">Close</button></div>
        ${edit ? `<span class="lbl">Job</span><div class="stf-moveto"><span class="stf-note" style="flex:1 1 100%">${esc(SLOT_NAME[sec] || box[sec] || "")}. To change it, update the HR system.</span>
            <label class="chk stf-hp-chk"><input type="checkbox" data-hp ${hipoSet.has(p) ? "checked" : ""}> ★ High potential</label></div>` : ""}
        ${!edit && canFlag(sec) ? `<label class="chk stf-hp-chk" style="margin:2px 0 8px"><input type="checkbox" data-hp ${hipoSet.has(p) ? "checked" : ""}> ★ High potential</label>` : ""}
        ${hipoSet.has(p) && d.hipoAt ? `<div class="stf-note" style="margin:-2px 0 8px">★ Flagged by ${esc(d.hipoName || d.hipoBy || "")} · ${esc(new Date(d.hipoAt).toLocaleDateString())}</div>` : ""}
        <div class="two">${d.code && !shownCode(d) ? "" : `<div><span class="lbl">Code</span>${edit ? `<select data-bf="code" data-eid="${esc(p.eid)}"><option value="">—</option>${CODES.filter(c => seesPromo() || !READY_CODE.test(c)).map(c => `<option value="${c}" ${d.code === c ? "selected" : ""}>${c} · ${esc(CODE_LABEL[c])}</option>`).join("")}</select>` : codePill(d.code)}</div>`}
          <div><span class="lbl">Date of hire</span>${edit ? `<input type="date" data-bf="hired" data-eid="${esc(p.eid)}" value="${esc(d.hired || (hrD && hrD.n) || "")}"${!d.hired && hrD && hrD.n ? ' class="from-hr"' : ""}>` : hireCell(p, M.trackFrom)}</div></div>
        ${edit && !d.hired ? (hrD && hrD.n ? `<div class="stf-note"><span tabindex="0" data-tip="${esc(LMHR.tip(hrD))}">From HR report</span>. Type over it to correct it here; clear it to go back to the HR date.</div>` : p.firstSeen ? `<div class="stf-note">${hireCell(p, M.trackFrom)}</div>` : "") : ""}
        <span class="lbl">Mentor</span>${val("mentor", `<input type="text" list="${listId}" data-bf="mentor" data-eid="${esc(p.eid)}" value="${esc(d.mentor || "")}" placeholder="Mentor">`)}
        ${LMComments.sees(who(p), G.session()) ? `<span class="lbl">Comments</span>${LMComments.box(who(p))}` : ""}
        ${d.at ? `<div class="stf-note" style="margin-top:8px">Last edit: ${esc(d.by || "")} · ${esc(new Date(d.at).toLocaleDateString())}</div>` : ""}
      </div>`;
    };
    const T = s.T, H = T.hist, canT = canSetTargets();
    if (s.cs) return `<div class="stf-board cs-board">
        ${edit || s.hipo.length ? bucket("hipo", "★ High Potential", s.hipo, s.hipo.length) : ""}${bucket("gm", "General Manager", s.gm, s.gm.length)}${bucket("agm", "Assistant General Manager", s.agm, s.agm.length)}${bucket("shift", "Shift Managers", s.shift, s.shift.length)}
        ${bucket("tm", "Team Members", s.tm, s.tm.length)}${s.other.length ? bucket("other", esc([...new Set(s.other.map(p => p.role))].join(", ")), s.other, s.other.length) : ""}
      </div>${pick ? drawer(pick) : ""}<datalist id="${listId}">${mgrNames.map(n => `<option value="${esc(n)}">`).join("")}</datalist>`;
    const tIn = (k, label, have, sug) => `<div class="stf-tg"><div class="l">${label}</div>
        <div class="row"><b>${have}</b><span class="stf-muted">now, goal</span>${canT ? `<input type="number" min="0" max="60" data-tk="${k}" value="${T.src[k] === "set" ? T[k] : ""}" placeholder="${T[k]}">` : `<b>${T[k]}</b>`}</div>
        ${sug != null ? `<div class="stf-sug" tabindex="0" data-tip="${esc(whyTarget(Object.assign({}, T, { [k]: sug, src: Object.assign({}, T.src, { [k]: T.goal ? "leadmi" : "suggested" }) }), k))}">Suggested: ${sug}</div>` : `<div class="stf-muted" style="font-size:.7rem">&nbsp;</div>`}</div>`;
    const targetPanel = `<div class="stf-sec"><h4><span>Staffing targets${H ? tip(`Suggested goals, from about ${H.weeks.toFixed(1)} weeks of punches:\nThe store is open about ${H.open} hours a week.\nIt needs about ${H.need} manager hours (${H.ratio} managers on the clock per open hour).\nSalaried managers cover about ${H.sal}, so shift managers fill about ${Math.max(0, H.need - H.sal)} hours, about ${H.avgShift} h each.\nCrew work about ${H.crew} hours a week, about ${H.avgCrew} h per person.\nType a goal to change it. Suggestions update as punches are uploaded.`) : ""}${canT ? "" : tip("GMs, District Managers and Directors can set these.\nUnlock editing first.")}</span><span>${T.at ? "set by " + esc(T.by) + " · " + esc(new Date(T.at).toLocaleDateString()) : `<span class="tmtip" tabindex="0" data-tip="Nobody has set this store's goals yet, so these are suggestions.\nType a goal, or click Use suggestions.">suggested</span>`}</span></h4>
      <div class="stf-tgs">${tIn("gm", "GM", s.gm.length, null)}${tIn("agm", "AGM", s.agm.length, null)}${tIn("shift", "Shift managers", s.have.shift, T.goal ? T.goal.shift : H && H.shift)}${tIn("team", "Team members", s.have.team, T.goal ? T.goal.crew : H && H.team)}
        ${canT && (T.goal || H) ? `<button class="btn xs" data-act="usesug" style="align-self:center">Use suggestions</button>` : ""}</div>
      </div>`;
    return `<div class="stf-panel accent">
      <div class="stf-sec stf-head"><div class="stf-bar"><div class="grow"><h3>${esc(s.name)} <span class="stf-muted" style="font-weight:600">#${esc(s.num)}</span></h3><div class="stf-note">District Manager: ${esc(s.dm)}${tip("GM and AGM come from FindMi.\nEveryone else comes from the time punches.")}</div></div>
        <span class="stf-note">To hire: ${storeGap(s)}</span>
        ${IDEAL.data[s.num] ? `<span class="stf-note">Last 6 weeks vs BK Ideal: ${idealCell(IDEAL.data[s.num])}</span>` : ""}
        ${viewer() === "gm" && M.stores.length === 1 || orgReady() ? "" : '<button class="btn xs" data-act="bclose">Close</button>'}</div>
        ${sheetActions(s)}</div>
      ${nWi ? `<div class="stf-whatif-bar"><span>${nWi === 1 ? "1 what-if" : nWi + " what-ifs"} on this board, not saved.</span><button type="button" class="btn xs" data-unwhatif="*">Clear</button></div>` : ""}
      <div class="stf-board">
        ${edit || s.hipo.length ? bucket("hipo", "★ High Potential", s.hipo, s.hipo.length, null) : ""}${bucket("gm", "General Manager", s.gm, s.gm.length, "gm")}${bucket("agm", "Assistant General Manager", s.agm, s.agm.length, "agm")}
        ${bucket("shift", "Shift Managers", s.shift, s.have.shift, "shift")}
        ${bucket("tm", "Team Members", s.tm, team, "team", s.agm.length ? `· includes ${s.agm.length} AGM${s.agm.length === 1 ? "" : "s"}` : "")}
      </div>
      ${habits("panel", s.num)}
      ${targetPanel}
      ${covTile(s)}
      ${pick ? drawer(pick) : ""}
      <datalist id="${listId}">${mgrNames.map(n => `<option value="${esc(n)}">`).join("")}</datalist>
    </div>`;
  }


  /* ---------- C-stores ---------- */
  // What an opened C-store needs, first thing on its sheet, worded like a Burger King's (sheetActions)
  function csActions(s) {
    const n = csUp(s).length, ready = s.counts.R + s.counts.R1;
    return [s.counts.AR ? { text: `${s.counts.AR} at risk`, tone: "warn", tip: "People coded AR may leave soon.\nCheck in with them this week." } : null,
      ready ? { text: `${ready} ready to move up`, tone: "ok", tip: "People coded R (ready now) or R1 (ready within a month).\nPlan their next step." } : null,
      n ? { text: `⬆ ${n} to consider promoting`, tone: "info", tip: `${moveUpWords(csUp(s).map(x => x.p))}\nThey've been with us longer than ${PROMO_PCT}% of C-store people in the same job.` } : null].filter(Boolean)
      .map(x => `<span class="org-act ${x.tone}" tabindex="0" data-tip="${esc(x.tip)}">${esc(x.text)}</span>`).join("");
  }
  // The opened store's boxes, person cards and drawer (cstore.js draws the rest of its sheet)
  function csSheet(code) { startBench(); csPrep(); const s = csModel(code); return { board: benchSheet(s, { trackFrom: "", stores: [] }), actions: csActions(s) }; }
  function csBind(el) {
    const board = el.querySelector(".cs-board"), at = board && LMOrg.at().here; if (!board) return;
    if (!(lastMount && lastMount.container.contains(el))) {
      if (!el._stfOut) { el._stfOut = true; el.addEventListener("focusout", () => setTimeout(() => { if (pendingRender && !typing(el)) { pendingRender = false; rerenderLast(); } }, 0)); }
      csMount = el;
    }
    bindSheet(el, csModel(at.num));
  }
  // true while someone is typing on or dragging a card, so a redraw doesn't take it out of their hands; it's drawn when they finish
  const csHold = el => { const hold = !!el.querySelector(".cs-board, .cm") && (DRAG.on || !!(typing(el) && document.activeElement.closest(".stf-drawer, .cm"))); if (hold) pendingRender = true; return hold; };
  // How many are ready, at risk and to consider at these C-stores: a District Manager's card (dmcard.js) and a store's own
  function csCounts(codes) {
    csPrep(); const L = codes.map(csModel), sum = f => L.reduce((a, s) => a + f(s), 0), ready = s => s.counts.R + s.counts.R1, risk = s => s.counts.AR, up = s => csUp(s).length, outOf = s => global.LMCsTeam ? LMCsTeam.clocks([s]).filter(r => r.kind === "out") : [], off = L.flatMap(outOf);
    const by = (f, head) => head + "\n" + L.filter(f).sort((a, b) => f(b) - f(a)).slice(0, 8).map(s => `• ${s.name}: ${f(s)}`).join("\n");
    const one = (f, text, tone, head) => { const n = sum(f); return n ? { n, text: `${n} ${text}`, tone, tip: by(f, head) } : null; };
    return { out: off.length ? { n: off.length, gm: off.some(r => r.title === "GM"), text: LMCsTeam.kinds(off), tone: "bad", tip: `${LMCsTeam.RULE}:\n${off.slice(0, 8).map(r => `• ${r.s.name}: ${r.p.name} (${r.title})`).join("\n")}` } : null,
      ready: one(ready, "ready to move up", "", "Ready to move up now or within a month:"), risk: one(risk, "at risk", "bad", "At risk of leaving. Talk with them this week:"), promo: one(up, "to consider promoting", "", `With us longer than ${PROMO_PCT}% of C-store people in the same job:`) };
  }
  // The "Manager punches" line on a card of C-stores (dmcard.js), or null when nobody's punches can say
  function csOut(n) {
    if (!global.LMCsTeam || !global.LMDmCard) return null;
    csPrep(); const all = g => LMCsTeam.clocks(g.stores.map(s => csModel(s.num))), out = g => all(g).filter(r => r.kind === "out"), O = out(n), hits = new Set(O.map(r => r.s.num)).size; if (!all(n).length) return null;
    return { grade: LMDmCard.byStores(hits, n.stores.length), why: LMDmCard.why(hits, n.stores.length, LMClock.WHAT), note: O.length ? LMCsTeam.kinds(O) : "", v: O.length,
      tip: O.length ? LMOrg.tipLines(n, g => { const L = out(g); return L.length ? { v: L.length, t: LMCsTeam.kinds(L) + (n.kind === "dm" ? "" : ` at ${LMOrg.nums(g.stores.filter(s => L.some(r => r.s.num === s.num)))}`) } : null; }) : "Every salaried GM and AGM is clocking in." };
  }
  // the lines only Bench Plan has on a C-store's card (cstore.js), and what's under them
  function csLines(code) {
    const c = csCounts([code]), some = global.LMCsTeam && LMCsTeam.clocks([csModel(code)]).length;
    return { out: some ? outBadge(c.out ? c.out.n : 0, c.out && c.out.gm, c.out && c.out.tip) : "", promo: promoBadge(c.promo ? c.promo.n : 0, c.promo && c.promo.tip), more: moreLine(c.ready ? c.ready.n : 0, c.risk ? c.risk.n : 0) };
  }
  // Bench Plan's cards, search and lists of names over the C-stores at this level
  function csTop() {
    const L = LMOrg.here().filter(x => x.cs).map(x => csModel(x.num)), all = f => L.flatMap(s => s.people.filter(f).map(p => ({ p, s }))), q = state.bq.trim().toLowerCase();
    const lists = { cready: all(p => /^(R|R1)$/.test(p.doc.code || "")), crisk: all(p => p.doc.code === "AR"), chipo: L.flatMap(s => s.hipo.map(p => ({ p, s }))), promo: L.flatMap(csUp).sort((a, b) => tenureMo(b.p) - tenureMo(a.p)) };
    const card = (k, cls, l, sub, t) => { const v = lists[k].length, on = state.blist === k; return `<button type="button" class="stat stf-fcard ${v ? cls : "quiet"} ${on ? "on" : ""}" data-blist="${k}" aria-expanded="${on}" data-tip="${esc(`${t}\nClick ${on ? "again to hide them" : "for the names"}.`)}"><div class="l">${l}${on ? " ✓" : ""}</div><div class="v">${v}</div><div class="s">${v ? sub : "Nobody right now"}</div></button>`; };
    const list = (rows, label) => `<div class="stf-panel stf-plist" role="region" aria-label="${esc(label)}">${rows.map(({ p, s }) => `<div class="r"><button type="button" class="who" data-goto="${esc(s.num + "|" + p.eid)}">${esc(p.name)}</button><span class="sub">${esc(p.role)} at ${esc(s.name)}${(m => m == null ? "" : ` · with us ${m < 1 ? "under a month" : fmtMo(m).replace(/^1 months$/, "1 month")}`)(tenureMo(p))}</span>${p.doc.code ? codePill(p.doc.code) : ""}</div>`).join("") || `<div class="stf-empty">Nobody${label === "Search" ? " by that name" : " right now"}.</div>`}</div>`;
    const names = { cready: "Ready to move up", crisk: "At risk", chipo: "High potential", promo: "Consider promoting" };
    // the same two cards Burger King has, when there's something to go by
    const X = global.LMCsTeam, nums = L.map(s => s.num), C = X && global.LMClock && LMClock.canSee() ? X.clocks(L) : [], out = C.filter(r => r.kind === "out"), fl = global.LMFloat ? LMFloat.summary(nums) : null;
    const more = (k, cls, l, v, sub, t) => { const on = state.blist === k; return `<button type="button" class="stat stf-fcard ${v ? cls : "quiet"} ${on ? "on" : ""}" data-blist="${k}" aria-expanded="${on}" data-tip="${esc(`${t}\nClick ${on ? "again to hide them" : "for the names"}.`)}"><div class="l">${l}${on ? " ✓" : ""}</div><div class="v">${v}</div><div class="s">${sub}</div></button>`; };
    const found = q ? all(() => true).filter(({ p, s }) => (p.name + " " + s.name + " " + s.dm).toLowerCase().includes(q)) : null;
    return `<div class="stf-cards lm-sum" style="--boxes:${Object.keys((LM0().stores) || {}).length ? 10 : 7}">
        ${X && global.LMClock && LMClock.canSee() ? more("clock", "bad", "Not clocking in", out.length, out.length ? `<b class="c-bad">${esc(LMClock.kinds(out))}</b>` : C.length ? "Nobody right now" : "No punches yet", `${X.RULE}.\nTime off, and days with no manager hours in Settings, don't count.`) : ""}
        <div class="stat stf-fcard"><div class="l">Stores</div><div class="v">${L.length}</div><div class="s">${(n => `${n} District Manager${n === 1 ? "" : "s"}`)(new Set(L.map(s => s.dm)).size)}</div></div>
        ${card("chipo", "ok", "★ High potential", "flagged", "People flagged as high potential.")}
        ${card("cready", "ok", "Ready ≤1 mo", "coded R or R1", "Ready to move up now or within a month.")}
        ${card("crisk", "bad", "At risk", "coded AR", "People coded AR may leave soon.")}
        ${card("promo", "ok", "⬆ Consider promoting", "longest with us", `With us longer than ${PROMO_PCT}% of C-store people in the same job.\n"No Promotion now" takes someone off.`)}
        ${fl ? more("float", fl.over ? "warn" : "ok", "⇄ Floaters", fl.n, fl.over ? `<b class="c-bad">${fl.over} often over 40 hours</b>` : fl.n ? "work at 2 or more stores" : "Nobody right now", "Worked 3 or more shifts at each of 2 or more stores in the last 6 weeks.") : ""}
      </div>${state.blist === "clock" && C.length ? X.listHtml(L) : ""}${state.blist === "float" && fl && fl.any ? LMFloat.listHtml(nums, num => nums.includes(num)) : ""}${names[state.blist] ? list(lists[state.blist], names[state.blist]) : ""}
      <div class="stf-bar lm-tools"><input type="search" placeholder="Search store or person…" value="${esc(state.bq)}" data-act="bq"><span class="grow"></span>
        <span class="stf-note tmtip" tabindex="0" data-tip="${esc(CODES.map(c => c + ": " + CODE_LABEL[c]).join("\n"))}">Codes</span></div>
      ${found ? list(found.slice(0, 60), "Search") : ""}`;
  }
  function renderCsBench(el, LM) {
    if (global.LMGm && LMGm.on()) { LMOrg.on("staffing", () => rerenderLast()); LMOrg.csView(el); return; }   // a C-store GM's one page
    promoPrep(benchModel(LM));
    LMOrg.on("staffing", () => { state.bpick = ""; rerenderLast(); });
    el.innerHTML = `${csTop()}<div data-csv style="display:flex;flex-direction:column;gap:12px"></div>`;
    LMOrg.csView(el.querySelector("[data-csv]"));
    el.querySelectorAll("[data-blist]").forEach(b => b.addEventListener("click", () => { state.blist = state.blist === b.dataset.blist ? "" : b.dataset.blist; rerenderLast(); }));
    el.querySelectorAll("[data-goto]").forEach(b => b.addEventListener("click", () => {
      const [num, eid] = b.dataset.goto.split("|"), n = LMOrg.stores().find(x => x.num === num); if (!n) return;
      state.blist = ""; state.bq = ""; LMOrg.go({ do: n.do, dm: n.dm, store: num }); state.bpick = eid; rerenderLast(); LMOrg.reveal();
    }));
    const q = el.querySelector('[data-act="bq"]');
    q.addEventListener("input", () => { state.bq = q.value; const pos = q.selectionStart; render(lastMount.container, lastMount.LM); const x = lastMount.container.querySelector('[data-act="bq"]'); if (x) { x.focus(); x.setSelectionRange(pos, pos); } });
  }

  // One-time seed from the District Managers' Bench Planning Template files
  async function seedFromTemplates(parsedFiles, LM) {
    const M = benchModel(LM);
    const byNum = {}; M.stores.forEach(s => byNum[s.num] = s);
    let codes = 0, targets = 0, promos = 0; const unmatched = [], noStore = [];
    for (const f of parsedFiles) {
      for (const t of f.stores) {
        const s = t.num && byNum[fmNumOf(t.num)];
        if (!s) { noStore.push(t.unit); continue; }
        if (t.shiftTarget && t.shiftTarget !== DEFAULT_TARGETS.shift && !liveTarget(s.num)) { await saveDoc("target_" + s.num, { fmStore: s.num, shift: t.shiftTarget, ...stamp() }); targets++; }
        for (const x of [...t.gm, ...t.agm, ...t.shift, ...t.hipo, ...t.tm]) {
          const p = s.people.find(pp => samePerson(pp.name, x.name));
          if (!p) { unmatched.push(x.name + " (" + s.name + ")"); continue; }
          const d = {}; if (x.code && CODES.includes(x.code) && !p.doc.code) d.code = x.code;
          if (x.comments && !LMComments.list({ eid: p.eid, name: p.name }).length) d.comments = x.comments;
          if (x.mentor && !p.doc.mentor) d.mentor = x.mentor;
          if (x.hired instanceof Date && !p.doc.hired) d.hired = isoDay(x.hired.getTime());
          if (t.hipo.includes(x)) { d.section = "hipo"; d.hipo = true; }
          if (Object.keys(d).length) { await saveDoc(p.eid, { fmStore: s.num, name: p.name, role: p.role || "", ...d, ...stamp() }); codes++; }
        }
      }
      for (const pr of (f.promos || [])) { await saveDoc("promo_" + Date.now() + "_" + promos, { ...pr, fmStore: fmNumOf(digits((pr.location.match(/\d{3,6}/) || [""])[0])), ...stamp() }); promos++; }
    }
    return { codes, targets, promos, unmatched, noStore: [...new Set(noStore)] };
  }

  /* Bench sheet boxes: drag a tile between two tiles in its box to change the order, or into High Potential to flag them.
     A drop in another job box only shows a what-if (placeTile, never saved): jobs come from the HR system, not from here.
     Pointer events, so mouse, finger and pen all work. On touch a press-and-hold picks the tile up, so a normal swipe still scrolls. */
  /* A subtle arrow from someone to consider promoting to the open seat above them: the first person for each kind of
     open seat, or just whoever the pointer is on. Drawn over the board, so it follows wrapping on phones; redrawn when the board resizes. */
  // Gray dotted lines from each person to their what-if (no arrowhead, so they don't read like the green promotion arrows).
  function drawWhatIfs(board) {
    const old = board.querySelector(".stf-wi-lines"); if (old) old.remove();
    const gs = [...board.querySelectorAll(".stf-whatif")]; if (!gs.length) return;
    const B = board.getBoundingClientRect(), paths = [];
    gs.forEach(g => {
      const t = [...board.querySelectorAll(".stf-tile:not([data-copy])")].find(x => x.dataset.eid === g.dataset.whatif); if (!t) return;
      const a = t.getBoundingClientRect(), b = g.getBoundingClientRect();
      const up = b.top < a.top, x1 = a.left + a.width / 2 - B.left, y1 = (up ? a.top : a.bottom) - B.top, x2 = b.left + b.width / 2 - B.left, y2 = (up ? b.bottom : b.top) - B.top;
      const dy = Math.max(24, Math.abs(y1 - y2) / 2) * (up ? -1 : 1);
      paths.push(`<path d="M${x1},${y1} C${x1},${y1 + dy} ${x2},${y2 - dy} ${x2},${y2}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2 4" stroke-linecap="round"/><circle cx="${x2}" cy="${y2}" r="3" fill="currentColor"/>`);
    });
    if (!paths.length) return;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "stf-wi-lines"); svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("width", Math.round(B.width)); svg.setAttribute("height", Math.round(B.height));
    svg.innerHTML = paths.join(""); board.appendChild(svg);
  }
  function drawArrows(board) {
    drawWhatIfs(board);
    const old = board.querySelector(".stf-arrows"); if (old) old.remove();
    const ups = [...board.querySelectorAll(".stf-tile[data-up]:not([data-copy])")];
    if (!board._arrowRO && global.ResizeObserver) { board._arrowRO = new ResizeObserver(() => { if (!board.isConnected) { board._arrowRO.disconnect(); return; } drawArrows(board); }); board._arrowRO.observe(board); }
    if (!board._arrowHover) {
      board._arrowHover = true;
      const on = e => { const t = e.target.closest && e.target.closest(".stf-tile[data-up]"); const id = t ? t.dataset.eid : ""; if (id !== (board._arrowEid || "")) { board._arrowEid = id; drawArrows(board); } };
      board.addEventListener("pointerover", on); board.addEventListener("focusin", on);
      board.addEventListener("pointerleave", () => { if (board._arrowEid) { board._arrowEid = ""; drawArrows(board); } });
    }
    if (!ups.length) return;
    // the one under the pointer, or else the first person for each kind of open seat
    const hov = ups.find(x => x.dataset.eid === board._arrowEid);
    const pick = hov ? [hov] : [...new Set(ups.map(x => x.dataset.up))].map(k => ups.find(x => x.dataset.up === k));
    const B = board.getBoundingClientRect(), paths = [];
    pick.forEach(t => {
      const same = ups.filter(x => x.dataset.up === t.dataset.up), seats = [...board.querySelectorAll(`.stf-bk.${t.dataset.up} .stf-seat.need`)];
      const seat = seats[Math.min(same.indexOf(t), seats.length - 1)]; if (!seat) return;
      const a = t.getBoundingClientRect(), b = seat.getBoundingClientRect();
      const x1 = a.left + a.width / 2 - B.left, y1 = a.top - B.top, x2 = b.left + b.width / 2 - B.left, y2 = b.bottom - B.top;
      if (y1 <= y2 + 4) return;   // the seat isn't above them (an odd layout): no arrow rather than a confusing one
      const dy = Math.max(30, (y1 - y2) / 2);
      paths.push(`<path d="M${x1},${y1 - 2} C${x1},${y1 - dy} ${x2},${y2 + dy} ${x2},${y2 + 6}" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="5 5" stroke-linecap="round" marker-end="url(#stfArrowHead)"/>`);
    });
    if (!paths.length) return;
    const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "stf-arrows"); svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("width", Math.round(B.width)); svg.setAttribute("height", Math.round(B.height));
    svg.innerHTML = `<defs><marker id="stfArrowHead" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="currentColor"/></marker></defs>${paths.join("")}`;
    board.appendChild(svg);
  }
  function bindBenchBoard(el, sel) {
    const board = el.querySelector(".stf-board");
    if (!board) return;
    const edit = G.canEdit();
    const openPick = eid => { state.bpick = state.bpick === eid ? "" : eid; rerenderLast(); };
    drawArrows(board);
    // "Consider Promoting?" <-> "No Promotion now": a catch-all, no reason asked. GMs and up at their own stores, like the star.
    board.querySelectorAll("[data-mu]").forEach(b => {
      const flip = e => { e.preventDefault(); e.stopPropagation(); const eid = b.dataset.mu, had = BENCH.docs[eid] || null, S = G.session() || {}; let C = null; try { C = typeof CLAIMS !== "undefined" ? CLAIMS : null; } catch (x) {}
        const tl = b.closest(".stf-tile");
        saveDoc(eid, Object.assign(had ? {} : { fmStore: sel.num, name: tl.dataset.name, role: tl.dataset.role }, { moveUpNo: !(had && had.moveUpNo), moveUpBy: (C && C.lmEmail) || S.email || G.editor(), moveUpName: G.editor(), moveUpAt: Date.now() })).then(rerenderLast); };
      b.addEventListener("click", flip);
      b.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") flip(e); });
    });
    board.querySelectorAll(".stf-tile").forEach(t => {
      t.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPick(t.dataset.eid); return; }
        if (edit && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); keyMove(board, sel, t, e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 1); }
      });
      t.addEventListener("contextmenu", e => { if (e.pointerType !== "mouse") e.preventDefault(); });
      t.addEventListener("pointerdown", e => {
        if (e.button > 0 || e.target.closest("[data-mu]")) return;
        const id = e.pointerId, touch = e.pointerType !== "mouse", x0 = e.clientX, y0 = e.clientY, r = t.getBoundingClientRect();
        let armed = edit && !touch, started = false, lift = null, drop = null, ph = null, raf = 0, lastY = y0, hold = 0;
        if (edit && touch) hold = setTimeout(() => { armed = true; t.classList.add("held"); if (navigator.vibrate) navigator.vibrate(12); }, 300);
        const block = ev => { if (armed) ev.preventDefault(); };   // once held, the finger drags the tile instead of scrolling
        const clearMarks = () => { board.querySelectorAll(".over-drop").forEach(x => x.classList.remove("over-drop")); if (ph) { ph.remove(); ph = null; } };
        const begin = () => {
          started = true; DRAG.on = true;
          lift = t.cloneNode(true); lift.classList.add("lift"); lift.classList.remove("held", "pick"); lift.style.width = r.width + "px";
          board.closest(".stf").appendChild(lift); t.classList.add("ghosted"); t.classList.remove("held");
          document.body.classList.add("stf-drag-on");
          const tick = () => { const edge = 70, H = window.innerHeight; if (lastY < edge) window.scrollBy(0, -Math.ceil((edge - lastY) / 4)); else if (lastY > H - edge) window.scrollBy(0, Math.ceil((lastY - (H - edge)) / 4)); raf = requestAnimationFrame(tick); };
          raf = requestAnimationFrame(tick);
        };
        const move = ev => {
          if (ev.pointerId !== id) return;
          const dist = Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0);
          lastY = ev.clientY;
          if (!started) {
            if (!armed) { if (dist > 8) finish(ev, true); return; }
            if (dist < 6) return;
            begin();
          }
          ev.preventDefault();
          lift.style.left = (ev.clientX - (x0 - r.left)) + "px"; lift.style.top = (ev.clientY - (y0 - r.top)) + "px";
          clearMarks(); drop = null;
          const at = document.elementFromPoint(ev.clientX, ev.clientY), bk = at && at.closest && at.closest(".stf-bk");
          if (!bk || !board.contains(bk)) return;
          bk.classList.add("over-drop");
          const tiles = [...bk.querySelectorAll(".stf-tile")].filter(x => x !== t);
          const hit = tiles.find(x => { const q = x.getBoundingClientRect(); return ev.clientY < q.top || (ev.clientY < q.bottom && ev.clientX < q.left + q.width / 2); });
          drop = { sec: bk.dataset.bk, before: hit ? hit.dataset.eid : null };
          ph = document.createElement("div"); ph.className = "stf-ph";
          if (hit) hit.before(ph); else if (tiles.length) tiles[tiles.length - 1].after(ph); else bk.querySelector(".stf-tiles").prepend(ph);
        };
        const finish = (ev, abandon) => {
          if (ev.pointerId !== id) return;
          clearTimeout(hold); cancelAnimationFrame(raf);
          window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", cancel);
          t.removeEventListener("touchmove", block);
          t.classList.remove("held", "ghosted"); clearMarks(); if (lift) lift.remove();
          document.body.classList.remove("stf-drag-on");
          const was = started; DRAG.on = false;
          if (abandon) { if (was && pendingRender) { pendingRender = false; rerenderLast(); } return; }
          if (!was) { openPick(t.dataset.eid); return; }
          if (drop && drop.sec === t.dataset.sec && drop.before === nextEid(t) && whatIfs(sel.num)[t.dataset.eid]) { setWhatIf(sel.num, t.dataset.eid, ""); rerenderLast(); return; }
          if (drop && !(drop.sec === t.dataset.sec && drop.before === nextEid(t))) placeTile(board, sel, t, drop);
          else if (pendingRender) { pendingRender = false; rerenderLast(); }
        };
        const up = ev => finish(ev, false), cancel = ev => finish(ev, true);
        window.addEventListener("pointermove", move, { passive: false }); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", cancel);
        t.addEventListener("touchmove", block, { passive: false });
      });
    });
  }
  const BOX_ORDER = ["gm", "agm", "shift", "hipo", "tm"];
  const tilesIn = (board, sec) => [...board.querySelectorAll(`.stf-tile[data-sec="${sec}"]`)];
  function nextEid(t) { const l = tilesIn(t.closest(".stf-board"), t.dataset.sec), i = l.indexOf(t); return l[i + 1] ? l[i + 1].dataset.eid : null; }
  // Keyboard: Alt + arrow moves a tile one place; past either end of a box it goes to the next box.
  function keyMove(board, sel, t, step) {
    const order = t.hasAttribute("data-copy") ? ["hipo"] : BOX_ORDER.filter(k => k !== "hipo");
    const mine = tilesIn(board, t.dataset.sec), i = mine.indexOf(t), bi = order.indexOf(t.dataset.sec);
    let drop = null;
    if (step < 0) drop = i > 0 ? { sec: t.dataset.sec, before: mine[i - 1].dataset.eid } : bi > 0 ? { sec: order[bi - 1], before: null } : null;
    else drop = i < mine.length - 1 ? { sec: t.dataset.sec, before: mine[i + 2] ? mine[i + 2].dataset.eid : null } : bi < order.length - 1 ? { sec: order[bi + 1], before: (tilesIn(board, order[bi + 1])[0] || {}).dataset?.eid || null } : null;
    if (!drop) return;
    const eid = t.dataset.eid;
    placeTile(board, sel, t, drop).then(() => { const g = lastMount && lastMount.container.querySelector(`.stf-tile[data-sec="${drop.sec}"][data-eid="${eid.replace(/["\\]/g, "\\$&")}"]`); if (g) g.focus(); });
  }
  // A drag into another job box is only a what-if: the person stays where they are, and a faded copy of their name sits in the
  // box they were dropped on, joined by a dotted line. It lives in memory only (never saved; gone on reload) and changes no counts.
  const whatIfs = num => state.whatif[num] || (state.whatif[num] = {});
  const setWhatIf = (num, eid, sec) => { const w = whatIfs(num); if (sec) w[eid] = sec; else delete w[eid]; };
  const whatIfNote = () => { const m = "What-if only. Nothing was saved. Change jobs in the HR system."; if (typeof global.toast === "function") global.toast(m); else console.info(m); };
  // Save where a tile was dropped: the order of everyone in its box ("slotOrder"). Only High Potential, a flag, takes people from another box.
  async function placeTile(board, sel, src, drop) {
    const eid = src.dataset.eid, copy = src.hasAttribute("data-copy"), base = r => ({ fmStore: sel.num, name: r.dataset.name, role: r.dataset.role });
    // High Potential is a flag: dropping in adds a copy (the person stays in their position box), dragging the copy out removes it.
    if (drop.sec === "hipo" || copy) {
      if (drop.sec !== "hipo") { await saveDoc(eid, { ...base(src), hipoOrder: null, ...stamp(), ...hipoStamp(false, lvlIn(sel, eid)) }); rerenderLast(); return; }
      const list = tilesIn(board, "hipo").filter(x => x.dataset.eid !== eid);
      let at = drop.before ? list.findIndex(x => x.dataset.eid === drop.before) : -1;
      if (at < 0) at = list.length;
      list.splice(at, 0, src);
      const jobs = list.map((r, i) => {
        const isSrc = r === src, d = BENCH.docs[r.dataset.eid] || {};
        if (!isSrc && d.hipoOrder === i) return null;
        return saveDoc(r.dataset.eid, Object.assign({ ...base(r), hipoOrder: i }, isSrc ? { ...stamp(), ...hipoStamp(true, lvlIn(sel, r.dataset.eid)) } : {}));
      });
      rerenderLast(); await Promise.all(jobs); rerenderLast(); return;
    }
    // A drag into another box doesn't change anyone's job (the owner's call): it snaps back and says where to change it.
    if (drop.sec !== src.dataset.sec) { setWhatIf(sel.num, eid, drop.sec); whatIfNote(); rerenderLast(); return; }
    if (whatIfs(sel.num)[eid]) setWhatIf(sel.num, eid, "");   // dragged back into their own box: the what-if goes away
    const list = tilesIn(board, drop.sec).filter(x => x !== src);
    let at = drop.before ? list.findIndex(x => x.dataset.eid === drop.before) : -1;
    if (at < 0) at = list.length;
    list.splice(at, 0, src);
    const jobs = [];
    list.forEach((r, i) => {
      const isSrc = r === src, d = BENCH.docs[r.dataset.eid] || {};
      if (!isSrc && d.slotOrder === i) return;
      const data = { fmStore: sel.num, name: r.dataset.name, role: r.dataset.role, slotOrder: i };
      if (isSrc) Object.assign(data, stamp());
      jobs.push(saveDoc(r.dataset.eid, data));
    });
    rerenderLast();
    await Promise.all(jobs);
    rerenderLast();
  }

  function renderBench(el, LM) {
    if (orgReady() && LMOrg.atCs()) { renderCsBench(el, LM); return; }   // C-stores: none of BK's goals or seats
    const M = benchModel(LM);
    promoPrep(M);
    const dms = [...new Set(M.stores.map(s => s.dm))].sort();
    if (state.bdm && !dms.includes(state.bdm)) state.bdm = "";
    if (!state.bdm && dms.length === 1) state.bdm = dms[0];
    const who = viewer();
    loadIdeal(M.stores.map(s => s.num));
    // A GM lands right on their own store's bench sheet.
    const S = G.session(), me = S ? (S.refId || S.email || S.role || "") : "";
    if (state.landed !== me && M.stores.length) { state.landed = me; state.bf = ""; state.blist = ""; state.bq = ""; state.bdo = ""; if (who !== "dm") state.bdm = ""; state.bsel = who === "gm" && M.stores.length === 1 ? M.stores[0].num : ""; }
    const P = orgReady() ? LMOrg.place() : null;
    if (P) { LMOrg.on("staffing", () => { state.bpick = ""; rerenderLast(); }); state.bdo = P.do; state.bdm = P.dm; state.bsel = P.store; state.hereNums = new Set(LMOrg.here().map(x => x.num)); }
    else state.hereNums = null;
    const sel = M.stores.find(s => s.num === state.bsel);
    const scoped = P ? M.stores.filter(s => state.hereNums.has(s.num)) : M.stores;
    const tot = { gmOpen: scoped.filter(s => !s.gm.length).length, agmOpen: scoped.filter(s => !agmHeld(s)).length, shift: tenth(scoped.reduce((a, s) => a + s.have.shift, 0)), target: scoped.reduce((a, s) => a + s.target, 0), ready: scoped.reduce((a, s) => a + s.counts.R + s.counts.R1, 0), risk: scoped.reduce((a, s) => a + s.counts.AR, 0) };
    const card = (k, cls, l, v, sub) => `<button type="button" class="stat stf-fcard ${cls}${!+v && cls !== "bad" && cls !== "warn" && k ? " quiet" : ""} ${k && state.bf === k ? "on" : ""}" data-bfil="${k}" aria-pressed="${k ? state.bf === k : !state.bf}" title="${k ? (state.bf === k ? "Showing only these stores. Click again to show all." : "Click to show only stores with " + esc(BF[k].txt)) : "Click to show all stores"}"><div class="l">${l}${k && state.bf === k ? " ✓" : ""}</div><div class="v">${v}</div><div class="s">${sub}</div></button>`;
    const clk = global.LMClock && LMClock.canSee() && LMClock.result(), clkOut = clk && clk.week ? clockOut(scoped) : null;
    if (!clkOut && state.blist === "clock") state.blist = "";
    const clkCard = clkOut ? `<button type="button" class="stat stf-fcard ${clkOut.length ? "bad" : "quiet"} ${state.blist === "clock" ? "on" : ""}" data-blist="clock" aria-expanded="${state.blist === "clock"}" data-tip="${esc(`${LMClock.RULE}.\nThey should clock in every shift.\nClick to see who.`)}"><div class="l">Not clocking in</div><div class="v">${clkOut.length}</div><div class="s">${clkOut.length ? `<b class="c-bad">${esc(LMClock.kinds(clkOut))}</b>` : "&nbsp;"}</div></button>` : global.LMClock && LMClock.canSee() ? `<div class="stat stf-fcard quiet"><div class="l">Not clocking in</div><div class="v">–</div><div class="s">No punches yet</div></div>` : "";
    const solo = P ? P.floor === "store" : who === "gm" && M.stores.length === 1 && !!sel;
    // Two lists of names (the stores at this level): who to consider promoting, who could work closer to home
    const promoL = scoped.flatMap(s => [].concat(s.varShift < 0 ? promoOf(s).map(p => ({ p, s, box: "tm" })) : [], !agmHeld(s) ? promoOf(s, false, "shift").map(p => ({ p, s, box: "shift" })) : []))
      .sort((a, b) => a.s.name.localeCompare(b.s.name) || tenureMo(b.p) - tenureMo(a.p));
    const fl = global.LMFloat ? LMFloat.summary(scoped.map(s => s.num)) : null;   // people who work at more than one store (floaters.js)
    const nearL = nearOf(scoped);
    if (state.blist === "near" && !homeOn()) state.blist = "";
    const lcard = (k, cls, l, v, sub, t) => `<button type="button" class="stat stf-fcard ${v ? cls : "quiet"} ${state.blist === k ? "on" : ""}" data-blist="${k}" aria-pressed="${state.blist === k}" aria-expanded="${state.blist === k}" data-tip="${esc(t + (state.blist === k ? "\nClick again to hide them." : ""))}"><div class="l">${l}${state.blist === k ? " ✓" : ""}</div><div class="v">${v}</div><div class="s">${sub}</div></button>`;
    const org = P ? true : !solo && M.stores.length > 1;   // everyone but a one-store GM gets the tile chart
    const summary = !org && (who === "do" || who === "all") ? dmSummary(M) : "";   // DOs and the office: one row per DM, click to open its stores   // a GM with one store just sees that store's sheet
    el.innerHTML = `
      ${`<div class="stf-cards lm-sum" style="--boxes:10">
        ${clkCard}
        ${card("", "", "Stores", scoped.length, (n => `${n} District Manager${n === 1 ? "" : "s"}`)(new Set(scoped.map(s => s.dm)).size))}
        ${card("gm", tot.gmOpen ? "bad" : "ok", "GM seats open", tot.gmOpen, tot.gmOpen ? `<b class="c-bad">Hire ${tot.gmOpen}</b>` : "&nbsp;")}
        ${card("agm", tot.agmOpen ? "bad" : "ok", "AGM seats open", tot.agmOpen, tot.agmOpen ? `<b class="c-bad">Hire ${tot.agmOpen}</b>` : "&nbsp;")}
        ${card("shift", tot.target - tot.shift > 0.5 ? "bad" : "ok", "Shift managers", tot.shift, `goal ${tot.target} · ${tot.target - tot.shift > 0.5 ? `hire ${Math.round(tot.target - tot.shift)}` : "full"}`)}
        ${seesPromo() ? card("ready", tot.ready ? "ok" : "", "Ready ≤1 mo", tot.ready, "&nbsp;") : ""}
        ${card("risk", tot.risk ? "bad" : "", "At risk", tot.risk, "&nbsp;")}
        ${!seesPromo() ? "" : lcard("promo", "ok", "⬆ Consider promoting", promoL.length, promoL.length ? "open seat above" : "Nobody right now", `With us longer than ${PROMO_PCT}% of their peers, and their own store has an open seat above them.\n"No Promotion now" takes someone off.\nClick for the names.`)}
        ${homeOn() ? lcard("near", "lmhome", "📍 Closer to home", nearL.length, nearL.length ? "store can spare them" : (LMHome.ready() ? "Nobody right now" : "Loading…"), `Live ${LMHome.MIN}+ miles closer to a store of the same brand that's short in their job, or ready to move up with no room at their store and an open seat above them within ${LMHome.GROW} miles of home.\nOnly when their own store has more than it needs.\nClick for the names.`) : ""}
        ${fl ? lcard("float", fl.over ? "warn" : "ok", "⇄ Floaters", fl.n, fl.over ? `<b class="c-bad">${fl.over} often over 40 hours</b>` : fl.n ? "work at 2 or more stores" : "Nobody right now", `Worked 3 or more shifts at each of 2 or more stores in the last 6 weeks.\nEach counts at every store by their share of hours there.\nClick for the names.`) : ""}
      </div>`}
      ${state.blist === "clock" && clkOut ? LMClock.listHtml(scoped) : ""}
      ${(state.blist === "promo" || state.blist === "near") ? peopleList(state.blist, state.blist === "promo" ? promoL : nearL) : ""}
      ${state.blist === "float" && fl ? LMFloat.listHtml(scoped.map(s => s.num), num => M.stores.some(x => x.num === num)) : ""}
      ${state.bf ? `<div class="stf-filt" role="status"><b>Showing only stores with ${esc(BF[state.bf].txt)}</b><button type="button" class="btn xs" data-bfil="">✕ Show all stores</button></div>` : ""}
      <div class="stf-bar lm-tools">
        ${solo || P ? "" : `<select data-act="bdm"><option value="">All District Managers</option>${dms.map(d => `<option ${d === state.bdm ? "selected" : ""}>${esc(d)}</option>`).join("")}</select>
        <input type="search" placeholder="Search store or person…" value="${esc(state.bq)}" data-act="bq">`}${P && !solo ? `<input type="search" placeholder="Search store or person…" value="${esc(state.bq)}" data-act="bq">` : ""}
        <span class="grow"></span>
        <span class="stf-note tmtip" tabindex="0" data-tip="${esc(CODES.filter(c => seesPromo() || !READY_CODE.test(c)).map(c => c + ": " + CODE_LABEL[c]).join("\n"))}">Codes</span>${tip(`Click a card to zoom in. Click a store to open its bench sheet${G.canEdit() ? " and set goals, codes, comments and mentors" : ""}.\nGoals are suggested from the punches until someone sets one.`)}
      </div>
      ${P ? (state.bq || state.bf ? `<div class="stf-panel">${benchRollup(M)}</div>` : "") + benchLadder(M, sel) : org ? (state.bq || state.bf ? `<div class="stf-panel">${benchRollup(M)}</div>` : "") + (sel && sel.dm !== state.bdm ? benchSheet(sel, M) : "") + orgChart(M, who, sel) : ""}
      ${org ? "" : sel ? benchSheet(sel, M) : ""}
      ${org ? "" : (() => {   // a stat-card filter or search puts the matching stores first, above the District Manager table
        const list = solo || (summary && (state.bdm || !(state.bq || state.bf))) ? "" : `<div class="stf-panel">${benchRollup(M)}</div>`;
        return summary && !state.bdm && (state.bq || state.bf) ? list + summary : summary + list;
      })()}`;
    el.querySelectorAll("[data-dmpick]").forEach(tr => tr.addEventListener("click", () => { state.bdm = state.bdm === tr.dataset.dmpick ? "" : tr.dataset.dmpick; state.bsel = ""; rerenderLast(); }));
    el.querySelectorAll("[data-dopick]").forEach(t => t.addEventListener("click", () => { state.bdo = t.dataset.dopick; state.bdm = ""; state.bsel = ""; rerenderLast(); }));
    el.querySelectorAll("[data-orgtop]").forEach(t => t.addEventListener("click", () => { state.bdo = ""; state.bdm = ""; state.bsel = ""; rerenderLast(); }));
    el.querySelectorAll(".stf-leaf[data-bnum]").forEach(t => t.addEventListener("click", () => { state.bsel = state.bsel === t.dataset.bnum ? "" : t.dataset.bnum; state.bpick = ""; rerenderLast(); if (state.bsel) setTimeout(() => { const d = el.querySelector(".stf-sheetdrop"); if (d) d.scrollIntoView({ block: "start", behavior: "smooth" }); }, 30); }));
    el.querySelectorAll(".stf-org [role=button]").forEach(t => t.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); t.click(); } }));
    el.querySelectorAll("[data-blist]").forEach(b => b.addEventListener("click", () => { const k = b.dataset.blist; state.blist = state.blist === k ? "" : k; rerenderLast(); }));
    el.querySelectorAll("[data-goto]").forEach(b => b.addEventListener("click", () => {
      const i = b.dataset.goto.indexOf("|"), num = b.dataset.goto.slice(0, i), eid = b.dataset.goto.slice(i + 1), s = M.stores.find(x => x.num === num); if (!s) return;
      state.blist = "";
      if (P) LMOrg.go({ do: s.doName || "", dm: s.dm, store: num }); else { state.bdm = s.dm; state.bsel = num; }
      state.bpick = eid; rerenderLast(); if (P) LMOrg.reveal();
      setTimeout(() => { const t = lastMount && lastMount.container.querySelector(`.stf-tile[data-eid="${eid.replace(/["\\]/g, "\\$&")}"]`); if (t) t.scrollIntoView({ block: "center", behavior: "smooth" }); }, 60);
    }));
    el.querySelectorAll("[data-bfil]").forEach(b => b.addEventListener("click", () => { const k = b.dataset.bfil; state.bf = k && state.bf !== k ? k : ""; state.bsel = ""; state.bpick = ""; rerenderLast(); }));
    if (P) LMOrg.bind(el);
    el.querySelectorAll("tr.stf-brow").forEach(tr => tr.addEventListener("click", () => { if (P) { LMOrg.go({ store: tr.dataset.bnum }); LMOrg.reveal(); return; } state.bsel = state.bsel === tr.dataset.bnum ? "" : tr.dataset.bnum; rerenderLast(); if (state.bsel) setTimeout(() => { const p = el.querySelector(".stf-panel.accent"); if (p) p.scrollIntoView({ block: "start", behavior: "smooth" }); }, 30); }));
    const on = (act, ev, fn) => { const x = el.querySelector(`[data-act="${act}"]`); if (x) x.addEventListener(ev, fn); };
    on("bdm", "change", e => { state.bdm = e.target.value; state.bsel = ""; renderNow(e.target); });
    on("bq", "input", e => { state.bq = e.target.value; const pos = e.target.selectionStart; render(lastMount.container, lastMount.LM); const q = lastMount.container.querySelector('[data-act="bq"]'); if (q) { q.focus(); q.setSelectionRange(pos, pos); } });
    on("bclose", "click", () => { state.bpick = ""; if (P) { LMOrg.go({ do: P.do, dm: P.dm }); return; } state.bsel = ""; rerenderLast(); });
    el.querySelectorAll("[data-tk]").forEach(inp => inp.addEventListener("change", () => {
      if (!sel) return; const raw = inp.value.trim();
      saveDoc("target_" + sel.num, { fmStore: sel.num, [inp.dataset.tk]: raw === "" ? null : Math.max(0, Math.round(+raw)), ...stamp() }).then(rerenderLast);
    }));
    on("usesug", "click", () => { const g = sel && (sel.T.goal ? { shift: sel.T.goal.shift, team: sel.T.goal.crew } : sel.T.hist); if (!g) return; saveDoc("target_" + sel.num, { fmStore: sel.num, shift: g.shift, team: g.team, ...stamp() }).then(rerenderLast); });
    bindSheet(el, sel);
  }
  // The opened store's boxes, person cards and drawer
  function bindSheet(el, sel) {
    el.querySelectorAll("[data-unwhatif]").forEach(b => b.addEventListener("click", e => {
      e.stopPropagation(); if (b.dataset.unwhatif === "*") state.whatif[sel.num] = {}; else setWhatIf(sel.num, b.dataset.unwhatif, ""); rerenderLast();
    }));
    el.querySelectorAll("[data-bf]").forEach(inp => inp.addEventListener("change", () => {
      const box = inp.closest("[data-name]"), f = inp.dataset.bf, eid = inp.dataset.eid;
      saveDoc(eid, { fmStore: sel.num, name: box.dataset.name, role: box.dataset.role, [f]: inp.value.trim(), ...stamp() }).then(rerenderLast);
    }));
    const dr = el.querySelector(".stf-drawer");
    if (dr) {
      // the card sits just under the app header, which is taller when its buttons wrap
      const hd = document.querySelector("body > header, header"); if (hd) document.documentElement.style.setProperty("--lm-hdr", Math.round(hd.getBoundingClientRect().height) + "px");
      dr.querySelectorAll("[data-mv]").forEach(b => b.addEventListener("click", () => {
        const t = el.querySelector(`.stf-tile:not([data-copy])[data-eid="${global.CSS.escape(dr.dataset.eid)}"]`);
        if (t && b.dataset.mv !== t.dataset.sec) placeTile(el.querySelector(".stf-board"), sel, t, { sec: b.dataset.mv, before: null });
      }));
      const hpc = dr.querySelector("[data-hp]");
      if (hpc) hpc.addEventListener("change", () => {
        if (!G.canEdit()) {   // GMs, DMs and Directors who aren't editors: just the flag on this one person
          const eid = dr.dataset.eid, had = BENCH.docs[eid];
          saveDoc(eid, Object.assign(had ? {} : { fmStore: sel.num, name: dr.dataset.name, role: dr.dataset.role }, hipoStamp(hpc.checked, lvlIn(sel, eid)))).then(() => renderNow());
          return;
        }
        const t = el.querySelector(`.stf-tile[data-copy][data-eid="${global.CSS.escape(dr.dataset.eid)}"]`) || el.querySelector(`.stf-tile:not([data-copy])[data-eid="${global.CSS.escape(dr.dataset.eid)}"]`);
        if (t) placeTile(el.querySelector(".stf-board"), sel, t, hpc.checked ? { sec: "hipo", before: null } : { sec: "tm", before: null }).then(() => renderNow());
      });
      dr.addEventListener("keydown", e => { if (e.key === "Escape") { state.bpick = ""; renderNow(); } });
    }
    const x = el.querySelector('[data-act="bpclose"]'); if (x) x.addEventListener("click", () => { state.bpick = ""; rerenderLast(); });
    if (sel) bindBenchBoard(el, sel);
  }


  /* ---------- rendering ---------- */
  const state = { dm: "", q: "", sel: "", from: "", to: "", heatMode: "mgr", onlyProblems: false, msg: "", view: "bench", bdm: "", bq: "", bf: "", landed: null, bsel: "", bdo: "", copen: new Set(), bpick: "", whatif: {}, pStore: "", covOpen: false, cdo: "", cdm: "", blist: "" };

  function pips(have, target) {
    let h = "";
    const n = Math.max(have, target);
    for (let i = 0; i < n; i++) h += `<span class="stf-pip ${i < Math.min(have, target) ? "on" : i < have ? "over" : ""}"></span>`;
    return `<span class="stf-pips" aria-hidden="true">${h}</span>`;
  }
  function countCell(list, target) {
    const n = list.length, cls = n >= target ? "" : "c-bad";
    const names = list.map(m => m.name + (m.guess ? "?" : "")).join(", ");
    return `<td class="n"><b class="${cls}" style="${n < target ? "color:var(--bad,#b91c1c)" : ""}">${n < target ? (n ? "⚠ " + n : "⚠ Open") : "✓ " + n}</b>${names ? `<div class="stf-who" title="${esc(names)}">${esc(names)}</div>` : `<div class="stf-who" style="color:var(--bad,#b91c1c)">Open</div>`}</td>`;
  }
  const STATUS_TXT = { bad: "No GM", warn: "Short", watch: "Thin bench", ok: "On target" };

  function statusChip(r) {
    let t = STATUS_TXT[r.status];
    if (r.status === "warn") t = r.short.agm ? "No AGM" : `Short ${r.short.shift} shift`;
    if (r.status === "watch") t = `Short ${r.short.shift} shift`;
    if ((r.status === "warn" || r.status === "watch") && !r.short.agm && r.targets.src.shift !== "set") t += " (vs suggestion)";
    return `<span class="pill ${r.status === "ok" ? "ok" : "bad"}">${esc(t)}</span>`;
  }

  function overview(res) {
    const rows = res.rows.filter(r => r.hasPunches || r.bench);
    const withP = rows.filter(r => r.hasPunches);
    const gmOpen = withP.filter(r => r.short.gm).length, agmOpen = withP.filter(r => r.short.agm).length;
    const shiftHave = withP.reduce((a, r) => a + Math.min(r.shift.length, r.targets.shift), 0), shiftTgt = withP.reduce((a, r) => a + r.targets.shift, 0);
    const gaps = withP.reduce((a, r) => a + r.gapHours, 0), red = withP.some(r => r.gapRed);
    return `<div class="stf-cards">
      <div class="stat"><div class="l">Stores</div><div class="v">${withP.length}</div><div class="s">with punches ${res.from ? fmtDay(res.from) + " – " + fmtDay(res.to) : ""}</div></div>
      <div class="stat ${gmOpen ? "bad" : "ok"}"><div class="l">GM seats open</div><div class="v" style="color:${gmOpen ? "var(--bad,#b91c1c)" : "var(--ok,#15803d)"}">${gmOpen}</div><div class="s">${gmOpen ? `<b class="c-bad">Hire ${gmOpen}</b>` : ""}</div></div>
      <div class="stat ${agmOpen ? "bad" : "ok"}"><div class="l">AGM seats open</div><div class="v" style="color:${agmOpen ? "var(--bad,#b91c1c)" : "var(--ok,#15803d)"}">${agmOpen}</div><div class="s">${agmOpen ? `<b class="c-bad">Hire ${agmOpen}</b>` : ""}</div></div>
      <div class="stat ${shiftTgt - shiftHave > 0 ? "bad" : "ok"}"><div class="l">Shift managers</div><div class="v">${shiftHave}<span class="stf-muted" style="font-size:1rem">/${shiftTgt}</span></div><div class="s">${shiftTgt - shiftHave > 0 ? `<b class="c-bad">Hire ${shiftTgt - shiftHave}</b>` : "Full"}</div></div>
      <div class="stat ${red ? "bad" : gaps ? "" : "ok"}"><div class="l">Hours without a manager${res.hWeeks ? ", average week" : ""}</div><div class="v" style="color:${red ? "var(--bad,#b91c1c)" : gaps ? "inherit" : "var(--ok,#15803d)"}">${gaps.toLocaleString()}</div><div class="s"><span class="tmtip" tabindex="0" data-tip="Hours when crew were on the clock and no manager was (GM, AGM or shift manager).\nAdd a manager to those hours.">crew, no manager</span></div></div>
    </div>`;
  }

  function table(res) {
    let rows = res.rows.filter(r => r.hasPunches || r.bench);
    if (state.cdm) rows = rows.filter(r => r.dm === state.cdm);
    if (state.q) { const q = state.q.toLowerCase(); rows = rows.filter(r => (r.name + " " + r.num + " " + r.dm).toLowerCase().includes(q)); }
    if (state.onlyProblems) rows = rows.filter(r => r.status !== "ok");
    if (!rows.length) return `<div class="stf-empty">No stores match.</div>`;
    let h = `<div class="stf-scroll"><table style="table-layout:fixed"><colgroup><col style="width:22%"><col style="width:13%"><col style="width:15%"><col style="width:12%"><col style="width:8%"><col style="width:8%"><col style="width:9%"><col style="width:13%"></colgroup><thead><tr><th>Store</th><th class="n">GM</th><th class="n">AGM</th><th class="n">Shift managers</th><th class="n">Bench ready</th><th class="n">Crew</th><th class="n" title="Clock hours with crew punched in and no manager on the clock${res.hWeeks ? ", in an average week" : ""}">Hrs w/o mgr</th><th>Status</th></tr></thead><tbody>`;
    let lastDm = null;
    // Each District Manager's stores fold under their row until clicked; a DM pick, search or "below target" shows matches open.
    const fold = !state.dm && !state.q && !state.onlyProblems && new Set(rows.map(r => r.dm)).size > 1;
    rows.forEach(r => {
      if (r.dm !== lastDm) {
        const grp = rows.filter(x => x.dm === r.dm);
        const s = grp.reduce((a, x) => a + Math.min(x.shift.length, x.targets.shift), 0), t = grp.reduce((a, x) => a + x.targets.shift, 0), below = grp.filter(x => x.status !== "ok").length;
        const open = !fold || state.copen.has(r.dm) || grp.some(x => x.num === state.sel);
        h += `<tr class="stf-dm ${fold ? "tg" : ""}"${fold ? ` data-covdm="${esc(r.dm)}" tabindex="0" role="button" aria-expanded="${open}"` : ""}><td colspan="8">${fold ? `<span class="car">${open ? "▾" : "▸"}</span>` : ""}District Manager: ${esc(r.dm)} <span class="stf-muted" style="font-weight:600">· ${grp.length} store${grp.length === 1 ? "" : "s"} · ${t - s > 0 ? `hire ${t - s} shift manager${t - s === 1 ? "" : "s"}` : "shift managers full"}${fold && below ? ` · <b style="color:var(--bad,#b91c1c)">${below} below target</b>` : ""}</span></td></tr>`;
        lastDm = r.dm;
      }
      if (fold && !state.copen.has(r.dm) && !rows.some(x => x.dm === r.dm && x.num === state.sel)) return;
      h += `<tr class="stf-row ${state.sel === r.num ? "sel" : ""}" data-num="${esc(r.num)}">
        <td><b>${esc(r.name)}</b> <span class="stf-muted">#${esc(r.num || "—")}</span>${!r.hasPunches ? ` <span class="pill na">no punches</span>` : ""}</td>
        ${countCell(r.gm, r.targets.gm)}${countCell(r.agm, r.targets.agm)}
        <td class="n"><b>${r.shift.length}</b>${tgt(r.targets, "shift")}${r.joined.length || r.left.length ? `<div class="stf-who" title="Compared with ${esc(fmtDay(res.prevFrom))} – ${esc(fmtDay(res.prevTo))}">${r.joined.length ? `<span style="color:var(--ok,#15803d)">+${r.joined.length} joined</span> ` : ""}${r.left.length ? `<span style="color:var(--bad,#b91c1c)">−${r.left.length} left</span>` : ""}</div>` : ""}</td>
        <td class="n">${r.ready.length ? `<b>${r.ready.length}</b>` : `<span class="stf-muted">0</span>`}</td>
        <td class="n"><b>${r.crew.length + r.agm.length}</b>${tgt(r.targets, "team")}</td>
        <td class="n">${r.hasPunches ? (r.gapHours ? `<b${r.gapRed ? ' style="color:var(--bad,#b91c1c)"' : ""}>${r.gapHours}</b>` : r.maybeHours ? "?" : `<span style="color:var(--ok,#15803d)">0</span>`) : "—"}</td>
        <td>${statusChip(r)}</td></tr>`;
    });
    return h + `</tbody></table></div>`;
  }

  function heatColor(v, max, kind) {
    if (v <= 0.02) return "transparent";
    const a = Math.min(1, 0.12 + 0.88 * (v / (max || 1)));
    return kind === "crew" ? `rgba(14,116,144,${a})` : kind === "gap" ? `rgba(232,9,27,${a})` : `rgba(37,29,127,${a})`;
  }

  // Hour-by-hour coverage for one store (managers, crew, hours with no manager), shared by the old coverage view and the Bench Plan sheet.
  function heatInner(r, res) {
    const H = r.heat, mode = r.plan && state.heatMode === "gap" ? "mgr" : state.heatMode; if (!H) return '<div class="stf-empty">No full week of punches yet.</div>';
    const grid = mode === "gap" ? H.gap : mode === "crew" ? H.crew : H.mgr;
    let max = 0; grid.forEach(row => row.forEach(v => { if (v > max) max = v; }));
    if (mode === "gap") max = Math.max(max, ...H.n);   // full red is every week, so one day in 6 weeks stays pale
    const usual = (d, h) => H.gap[d][h] >= 2 && H.gap[d][h] >= H.n[d] / 4;   // one day isn't a pattern
    let hm = `<div class="stf-heat"><div></div>${Array.from({ length: 24 }, (_, h) => `<div class="hd">${h % 3 === 0 ? hourLabel(h) : ""}</div>`).join("")}`;
    [1, 2, 3, 4, 5, 6, 0].forEach(d => {
      hm += `<div class="rl">${DOW[d]}</div>`;
      for (let h = 0; h < 24; h++) {
        const v = grid[d][h], g = H.gap[d][h], m = H.mgr[d][h], c = H.crew[d][h];
        const tip = `${DOW[d]} ${hourLabel(h)}m–${hourLabel((h + 1) % 24)}m · avg ${m.toFixed(1)} managers, ${c.toFixed(1)} crew on the clock${g ? ` · no manager on ${g} of ${H.n[d]} ${DOW[d]}s` : ""}`;
        const txt = mode === "gap" ? (v ? v : "") : v >= 0.05 ? (v >= 10 ? Math.round(v) : v.toFixed(1)) : "";
        const dark = mode === "gap" ? v / (max || 1) > 0.5 : v / (max || 1) > 0.5;
        hm += `<div class="c ${mode !== "gap" && usual(d, h) ? "gap" : ""}" title="${esc(tip)}" style="background:${heatColor(v, max, mode)};color:${dark ? "#fff" : "var(--ink-2,#334155)"}">${txt}</div>`;
      }
    });
    hm += `</div>`;
    const byHour = {}; Object.entries(r.gapByDowHour).forEach(([k, n]) => { const h = k.split("|")[1]; byHour[h] = (byHour[h] || 0) + n; });
    const worst = Object.entries(byHour).filter(x => x[1] > 1).sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 5).map(([h, n]) => `${hourLabel(+h)}m (${n} day${n === 1 ? "" : "s"})`);
    return `${global.LMShiftLead ? LMShiftLead.table(fmNumOf(r.num)) : ""}<div class="stf-sec"><div class="stf-bar"><h4 style="margin:0" class="grow"><span>Hour-by-hour coverage · average${res.hFrom ? ", " + fmtDay(res.hFrom) + " – " + fmtDay(res.hTo) : " per day"}</span></h4>
          <div class="seg" role="tablist"><button data-heat="mgr" class="${mode === "mgr" ? "on" : ""}">Managers</button><button data-heat="crew" class="${mode === "crew" ? "on" : ""}">Crew</button>${r.plan ? "" : `<button data-heat="gap" class="${mode === "gap" ? "on" : ""}">No-manager hours</button>`}</div></div></div>
        <div class="stf-sec">${r.hasPunches ? hm : '<div class="stf-empty">No punches for this store in the selected dates.</div>'}</div>
        <div class="stf-sec stf-legend">
          ${mode === "gap" ? `<span><i style="background:rgba(232,9,27,.8)"></i>Number of days that hour had crew on the clock and no manager</span>` :
            `<span><i style="background:${mode === "crew" ? "rgba(14,116,144,.8)" : "rgba(37,29,127,.8)"}"></i>Average ${mode === "crew" ? "crew" : "managers (GM, AGM, shift)"} on the clock</span>${r.plan ? "" : `<span><i style="outline:2px solid var(--red,#e8091b);outline-offset:-2px"></i>Often no manager: 2 or more of that weekday, and at least a quarter of them</span>`}`}
        </div>
        ${r.plan ? "" : `<div class="stf-sec"><h4><span>Hours with no manager${tip(`An hour counts as \"no manager\" when crew worked 30+ minutes in it and managers worked under 30.\nSchedule a manager into these hours.${r.maybeHours ? `\n${r.maybeHours} more${r.gapWk ? " a week" : ""} can't tell. ${MAYBE}` : ""}`)}</span><span>${r.gapHours} hrs${r.gapWk ? " a week" : ""}</span></h4>${worst.length ? `<div class="stf-note" style="font-size:.8rem;color:var(--ink-2,#334155)">Most often uncovered: ${esc(worst.join(" · "))}</div>` : `<div class="stf-note">${r.gapHours ? "No hour of the day was without a manager more than once." : r.maybeHours ? "No hour is sure to have had no manager, but some can't tell." : "A manager was on the clock every hour crew was working."}</div>`}`}
</div>
`;
  }

  function detail(r, res) {
    if (!r) return "";
    const person = (m, extra) => `<div class="stf-person"><span>${esc(m.name)}${m.guess ? ' <span class="pill info" title="Guessed from salaried punches; FindMi has no GM/AGM for this store">guess</span>' : ""}${m.train ? ' <span class="pill train">training</span>' : ""}</span><span class="h">${extra}</span></div>`;
    const mgrLine = (list, title, target) => `<div class="stf-sec"><h4><span>${title}</span><span>${list.length}/${target}</span></h4>${list.length ? list.map(m => person(m, m.onClock === false ? '<span style="color:var(--warn,#b45309)">no punches</span>' : (m.hours || 0).toFixed(1) + " h")).join("") : '<div class="stf-person" style="color:var(--bad,#b91c1c)">Open seat</div>'}</div>`;
    const benchSec = `<div class="stf-sec"><h4><span>Bench</span><span>${r.ready.length} ready now or within a month</span></h4>${r.ready.length ? r.ready.map(x => `<div class="stf-person"><span>${esc(x.name)}</span><span class="pill ok">${esc(CODE_LABEL[x.code] || x.code)}</span></div>`).join("") : '<div class="stf-note">Nobody coded R or R1 yet.</div>'}<button class="btn xs" data-open-bench="${esc(fmNumOf(r.num))}" style="margin-top:6px">Open bench plan</button></div>`;


    const shiftList = r.shift.map(e => person(e, e.hours.toFixed(1) + " h · last " + fmtDay(e.last))).join("") || '<div class="stf-person" style="color:var(--bad,#b91c1c)">None on the clock</div>';
    const other = r.otherSal.length ? `<div class="stf-sec"><h4><span>Other salaried on the clock</span><span>${r.otherSal.length}</span></h4>${r.otherSal.map(e => person(e, e.hours.toFixed(1) + " h")).join("")}<div class="stf-note">Salaried punches that FindMi doesn't list as this store's GM or AGM (could be an MIT, a cover manager, or FindMi needs updating).</div></div>` : "";

    return `<div class="stf-detail">
      <div class="stf-panel accent">
        <div class="stf-sec stf-head"><h3>${esc(r.name)} <span class="stf-muted" style="font-weight:600">#${esc(r.num)}</span></h3><div class="stf-note">District Manager: ${esc(r.dm)}${r.gmSrc ? ` · GM/AGM from ${esc(r.gmSrc)}` : ""}</div>
          ${global.LMOrg ? LMOrg.lines([
            ["No manager", [r.gapRed ? { text: `${r.gapHours} ${r.gapHours === 1 ? "hour" : "hours"}${r.gapWk ? " a week" : ""} with no manager`, tip: "Hours with crew on the clock and no manager, in these dates.\nSchedule a manager into them (see the grid)." } : null], !r.hasPunches ? "No punches in these dates" : r.maybeHours ? "Some hours can't tell" : r.gapHours ? "Few hours without a manager" : "✓ Always a manager"],
            ["Open seats", [r.short.gm ? { text: "⚠ Hire a GM" } : null, r.short.agm ? { text: "⚠ Hire an AGM" } : null], "✓ None"],
            ["Shift managers", [r.shift.length < r.targets.shift ? { text: `Hire ${r.targets.shift - r.shift.length} shift manager${r.targets.shift - r.shift.length === 1 ? "" : "s"}`, tip: `You should have ${r.targets.shift - r.shift.length} more shift manager${r.targets.shift - r.shift.length === 1 ? "" : "s"}. (Have ${r.shift.length}, goal ${r.targets.shift})` } : null], "✓ Full"],
            ["People", [r.ready.length ? { text: `${r.ready.length} ready to move up`, tone: "ok" } : null]],
          ]) : ""}</div>
        ${mgrLine(r.gm, "General Manager", r.targets.gm)}${mgrLine(r.agm, "Assistant GM", r.targets.agm)}
        <div class="stf-sec"><h4><span>Shift managers on the clock</span><span>${r.shift.length}/${r.targets.shift}</span></h4>${shiftList}${res.hasPrev || r.joined.length || r.left.length ? `<div class="stf-note" style="margin-top:6px">${r.joined.length ? `<b style="color:var(--ok,#15803d)">Joined:</b> ${esc(r.joined.map(e => e.name + " (" + e.why + ")").join(", "))}<br>` : ""}${r.left.length ? `<b style="color:var(--bad,#b91c1c)">Left:</b> ${esc(r.left.map(e => e.name + " (" + e.why + ")").join(", "))}` : ""}${!r.joined.length && !r.left.length ? "No manager changes this period." : ""}</div>` : ""}</div>
        ${other}${benchSec}
      </div>
      <div class="stf-panel">${heatInner(r, res)}</div>
    </div>`;
  }



  // Coverage as Director → District Manager → store tiles, like Bench Plan. Worst coverage first.
  function covAgg(L) {
    const P = L.filter(r => r.hasPunches);
    return { n: L.length, gap: P.reduce((a, r) => a + r.gapHours, 0), maybe: P.reduce((a, r) => a + r.maybeHours, 0), gapStores: P.filter(r => r.gapRed).length, wk: P.some(r => r.gapWk), few: P.length > 0 && P.every(r => r.gapFew), gmOpen: P.filter(r => r.short.gm).length, agmOpen: P.filter(r => r.short.agm).length,
      shift: P.reduce((a, r) => a + Math.min(r.shift.length, r.targets.shift), 0), target: P.reduce((a, r) => a + r.targets.shift, 0), below: P.filter(r => r.status !== "ok").length, noP: L.length - P.length };
  }
  function covPills(a) {
    const P = (c, t) => `<span class="pill ${c}">${t}</span>`;
    return [gapPill({ hasPunches: true, gapHours: a.gap, maybeHours: a.maybe, gapRed: a.gapStores > 0, gapFew: a.few, gapWk: a.wk }, "hr", "no manager", "✓ Always a manager"), a.gmOpen ? P("bad", `⚠ ${a.gmOpen} GM open`) : "", a.agmOpen ? P("bad", `⚠ ${a.agmOpen} AGM open`) : "", a.below ? P("bad", `${a.below} below target`) : ""].join("");
  }
  function covLeaf(kind, label, name, sub, a, attrs) {
    return `<div class="leaf stf-leaf" tabindex="0" role="button" ${attrs}>
      <div class="lh"><span class="kind ${kind}">${label}</span><div class="grow"><div class="ttl">${esc(name)}</div></div></div>
      <div class="sub">${sub}</div>
      <div class="stf-pills">${covPills(a)}</div>
      <div class="foot"><span>Shift managers ${a.shift}/${a.target}</span><span>${a.gapStores ? `${a.gapStores} of ${a.n} stores with gaps` : ""}</span></div></div>`;
  }
  function covStoreLeaf(r, sel) {
    const who = (arr, t) => arr.length ? esc(arr.map(p => p.name).join(", ")) : `<b style="color:var(--bad,#b91c1c)">⚠ ${t} open</b>`;
    return `<div class="leaf stf-leaf ${sel ? "sel" : ""}" tabindex="0" role="button" data-cnum="${esc(r.num)}" aria-expanded="${sel}">
      <div class="lh"><span class="kind store">Store</span><div class="grow"><div class="ttl">${esc(r.name)} <span class="stf-muted" style="font-weight:600">#${esc(r.num)}</span></div></div></div>
      <div class="sub">GM ${who(r.gm, "GM")}<br>AGM ${who(r.agm, "AGM")}</div>
      <div class="stf-pills">${gapPill(r, "hour", "no manager", "✓ Always a manager")}${statusChip(r)}</div>
      <div class="foot"><span>Shift managers ${r.shift.length}/${r.targets.shift} · crew ${r.crew.length + r.agm.length}</span><span>${r.ready.length ? `${r.ready.length} ready` : ""}</span></div></div>`;
  }
  function covOrg(res, sel) {
    const doOf = r => r.doName || NODO, rows = res.rows.filter(r => r.hasPunches || r.bench);
    const dos = [...new Set(rows.map(doOf))].sort((a, b) => (a === NODO) - (b === NODO) || a.localeCompare(b));
    if (state.cdo && !dos.includes(state.cdo)) state.cdo = "";
    if (state.cdm && !rows.some(r => r.dm === state.cdm)) state.cdm = "";
    const fDm = state.cdm, fDo = fDm ? doOf(rows.find(r => r.dm === fDm) || {}) : state.cdo;
    const anc = [], ancPill = (k, l, n, attr) => `<div class="anc" tabindex="0" role="button" ${attr}><span class="kind ${k}">${l}</span>${esc(n)}</div>`;
    const worst = (x, y) => y.a.gap - x.a.gap || y.a.gmOpen + y.a.agmOpen - x.a.gmOpen - x.a.agmOpen || x.k.localeCompare(y.k);
    let focus, kids;
    if (fDm) {
      const list = rows.filter(r => r.dm === fDm).sort((x, y) => y.gapHours - x.gapHours || x.name.localeCompare(y.name));
      anc.push(ancPill("vp", "All", "All Directors", "data-ctop"), ancPill("do", "DO", fDo, `data-cdo="${esc(fDo)}"`));
      focus = { kind: "dm", label: "DM", name: fDm, sub: `${list.length} store${list.length === 1 ? "" : "s"}`, a: covAgg(list) };
      kids = list.map(r => covStoreLeaf(r, sel && sel.num === r.num)).join("");
    } else if (fDo) {
      const list = rows.filter(r => doOf(r) === fDo);
      anc.push(ancPill("vp", "All", "All Directors", "data-ctop"));
      focus = { kind: "do", label: "DO", name: fDo, sub: `${new Set(list.map(r => r.dm)).size} District Managers · ${list.length} stores`, a: covAgg(list) };
      kids = [...new Set(list.map(r => r.dm))].map(k => { const L = list.filter(r => r.dm === k); return { k, L, a: covAgg(L) }; }).sort(worst)
        .map(({ k, L, a }) => covLeaf("dm", "DM", k, `${L.length} store${L.length === 1 ? "" : "s"}`, a, `data-cdm="${esc(k)}"`)).join("");
    } else {
      focus = { kind: "vp", label: "All", name: "All Directors", sub: `${dos.length} Directors of Operations · ${rows.length} stores`, a: covAgg(rows) };
      kids = dos.map(k => { const L = rows.filter(r => doOf(r) === k); return { k, L, a: covAgg(L) }; }).sort(worst)
        .map(({ k, L, a }) => { const n = new Set(L.map(r => r.dm)).size; return covLeaf("do", "DO", k, `${n} District Manager${n === 1 ? "" : "s"} · ${L.length} stores`, a, `data-cdo="${esc(k)}"`); }).join("");
    }
    const f = focus;
    return `<div class="chart stf-org">${anc.length ? `<div class="ancestors">${anc.join('<div class="anc-link"></div>')}</div>` : ""}
      <div class="focus"><div class="fh"><span class="kind ${f.kind}">${f.label}</span><div class="grow"><div class="ttl">${esc(f.name)}</div><div class="sub">${f.sub}</div></div></div>
        <div class="fm"><div class="stf-pills">${covPills(f.a)}</div><span class="sub">Shift managers ${f.a.shift}/${f.a.target}</span></div></div>
      <div class="stem"></div><div class="roots-wrap"><div class="roots">${kids || '<div class="empty">Nothing here.</div>'}</div></div></div>`;
  }

  function covLadder(res, sel) {
    const byNum = {}; res.rows.forEach(r => { byNum[r.num] = r; });
    const listOf = n => n.stores.map(x => byNum[x.num]).filter(Boolean);
    return LMOrg.chart({ leafClass: "stf-leaf",
      card: n => {
        if (n.kind !== "store") { const a = covAgg(listOf(n)); return `<div class="stf-pills">${covPills(a)}</div><div class="foot"><span>Shift managers ${a.shift}/${a.target}</span><span>${a.gapStores ? `${a.gapStores} of ${a.n} stores with gaps` : ""}</span></div>`; }
        const r = byNum[n.num]; if (!r) return `<div class="sub stf-muted">No punches yet</div>`;
        const who = (arr, t) => arr.length ? esc(arr.map(p => p.name).join(", ")) : `<b style="color:var(--bad,#b91c1c)">⚠ ${t} open</b>`;
        return `<div class="sub">GM ${who(r.gm, "GM")}<br>AGM ${who(r.agm, "AGM")}</div>
          <div class="stf-pills">${gapPill(r, "hour", "no manager", "✓ Always a manager")}${statusChip(r)}</div>
          <div class="foot"><span><span data-rank="shift">Shift managers ${r.shift.length}/${r.targets.shift}</span> · <span data-rank="crew">crew ${r.crew.length + r.agm.length}</span></span><span>${r.ready.length ? `<span data-rank="ready" data-rank0>${r.ready.length} ready</span>` : ""}</span></div>`;
      },
      focus: f => { const a = covAgg(listOf(f)); return `<div class="fm"><div class="stf-pills">${covPills(a)}</div><span class="sub">Shift managers ${a.shift}/${a.target}</span></div>`; },
      chip: n => { const r = byNum[n.num]; return !r || !r.hasPunches ? "" : r.gapHours ? `<span${r.gapRed ? ' class="c-bad"' : ""}>${r.gapHours} h</span>` : r.maybeHours ? "?" : '<span class="c-ok">✓</span>'; },
      panel: n => sel ? detail(sel, res) : `<div class="empty">No punches at ${esc(n.name)} in these dates.</div>`,
    });
  }

  function renderCoverage(container, LM) {
    if (orgReady() && LMOrg.atCs()) { LMOrg.on("staffing", () => rerenderLast()); LMOrg.csView(container); return; }
    const res = compute(LM, state.custom ? { from: state.from, to: state.to } : {});
    if (!state.custom) { state.from = res.hFrom; state.to = res.hTo; }   // follow the latest 6 full weeks as new exports arrive
    const dms = [...new Set(res.rows.filter(r => r.hasPunches || r.bench).map(r => r.dm))].sort();
    if (state.dm && !dms.includes(state.dm)) state.dm = "";
    const P = orgReady() ? LMOrg.place() : null;
    if (P) { LMOrg.on("staffing", () => rerenderLast()); state.cdo = P.do; state.cdm = P.dm; state.sel = P.store; }
    const hereN = P ? new Set(LMOrg.here().map(x => x.num)) : null;
    const sel = res.rows.find(r => r.num === state.sel);

    container.innerHTML = `
      ${!res.hasPunches ? `<div class="stf-panel"><div class="stf-empty">Import <b>TimePunches.csv</b> to see staffing. Bench plans can be imported now and will be matched by store number.</div></div>` : ""}
      ${res.hasPunches ? overview(P ? Object.assign({}, res, { rows: res.rows.filter(r => hereN.has(r.num)) }) : res) : ""}
      <div class="stf-bar">
        ${P ? "" : `<select data-act="dm"><option value="">All District Managers</option>${dms.map(d => `<option ${d === state.cdm ? "selected" : ""}>${esc(d)}</option>`).join("")}</select>`}
        <input type="search" placeholder="Search store…" value="${esc(state.q)}" data-act="q">
        <label class="chk"><input type="checkbox" data-act="probs" ${state.onlyProblems ? "checked" : ""}> Only stores below target</label>
        <span class="grow"></span>
        <span class="stf-note">Punches</span>
        <input type="date" data-act="from" value="${esc(state.from)}" min="${esc(res.dataFrom)}" max="${esc(res.dataTo)}">
        <span class="stf-note">to</span>
        <input type="date" data-act="to" value="${esc(state.to)}" min="${esc(res.dataFrom)}" max="${esc(res.dataTo)}">
        ${state.custom ? `<button class="btn" data-act="latest">Latest 6 weeks</button>` : ""}
        ${tip(`Click a store to see its managers and hour-by-hour coverage.\nGM and AGM come from FindMi${res.hasFindMi ? "" : " (not loaded, so they're guessed from salaried punches)"}.\nShift managers are people who punched in as Mgmt Hrly in ${state.custom ? "these dates" : `the latest ${PERIOD_DAYS} days`}.${res.longPunches ? `\n${res.longPunches} punch${res.longPunches === 1 ? "" : "es"} over ${MAX_PUNCH_HOURS} hours (likely missed punch-outs) are left out. Fix them in the time clock.` : ""}`)}
      </div>
      ${P ? (state.q || state.onlyProblems ? `<div class="stf-panel">${table(res)}</div>` : "") + covLadder(res, sel) : `${state.q || state.onlyProblems ? `<div class="stf-panel">${table(res)}</div>` : covOrg(res, sel)}
      ${sel ? detail(sel, res) : ""}`}`;
    if (P) LMOrg.bind(container);

    const rerender = rerenderLast;
    container.querySelectorAll("[data-open-bench]").forEach(b => b.addEventListener("click", e => { e.stopPropagation(); state.view = "bench"; if (P) { LMOrg.go({ store: b.dataset.openBench }); return; } state.bsel = b.dataset.openBench; rerenderLast(); }));
    container.querySelectorAll("tr[data-covdm]").forEach(tr => { const go = () => { const d = tr.dataset.covdm; if (state.copen.has(d)) { state.copen.delete(d); if (state.sel && (res.rows.find(x => x.num === state.sel) || {}).dm === d) state.sel = ""; } else state.copen.add(d); rerender(); }; tr.addEventListener("click", go); tr.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } }); });
    container.querySelectorAll("tr.stf-row").forEach(tr => tr.addEventListener("click", () => { if (P) { LMOrg.go({ store: tr.dataset.num }); LMOrg.reveal(); return; } state.sel = state.sel === tr.dataset.num ? "" : tr.dataset.num; rerender(); }));
    const on = (act, ev, fn) => { const el = container.querySelector(`[data-act="${act}"]`); if (el) el.addEventListener(ev, fn); };
    on("dm", "change", e => { state.cdm = e.target.value; state.dm = ""; state.sel = ""; renderNow(e.target); });
    const scrollSel = () => setTimeout(() => { const d = container.querySelector(".stf-detail"); if (d) d.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, 0);
    container.querySelectorAll("[data-cdo]").forEach(t => t.addEventListener("click", () => { state.cdo = t.dataset.cdo; state.cdm = ""; state.sel = ""; rerender(); }));
    container.querySelectorAll("[data-cdm]").forEach(t => t.addEventListener("click", () => { state.cdm = t.dataset.cdm; state.sel = ""; rerender(); }));
    container.querySelectorAll("[data-ctop]").forEach(t => t.addEventListener("click", () => { state.cdo = ""; state.cdm = ""; state.sel = ""; rerender(); }));
    container.querySelectorAll(".stf-leaf[data-cnum]").forEach(t => t.addEventListener("click", () => { state.sel = state.sel === t.dataset.cnum ? "" : t.dataset.cnum; rerender(); if (state.sel) scrollSel(); }));
    container.querySelectorAll(".stf-org [role=button]").forEach(t => t.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); t.click(); } }));
    on("q", "input", e => { state.q = e.target.value; const pos = e.target.selectionStart; render(lastMount.container, lastMount.LM); const q = lastMount.container.querySelector('[data-act="q"]'); if (q) { q.focus(); q.setSelectionRange(pos, pos); } });
    on("probs", "change", e => { state.onlyProblems = e.target.checked; renderNow(e.target); });
    on("from", "change", e => { state.custom = true; state.from = e.target.value || res.dataFrom; renderNow(e.target); });
    on("to", "change", e => { state.custom = true; state.to = e.target.value || res.dataTo; renderNow(e.target); });
    on("latest", "click", () => { state.custom = false; rerender(); });
  }

  function css() { if (!document.getElementById("stf-css")) { const st = document.createElement("style"); st.id = "stf-css"; st.textContent = CSS; document.head.appendChild(st); } }
  function render(container, LM) {
    css();
    if (!lastMount || lastMount.container !== container) {
      container.addEventListener("focusout", () => setTimeout(() => { if (pendingRender && !container.contains(document.activeElement)) { pendingRender = false; rerenderLast(); } }, 0));
    }
    lastMount = { container, LM }; pendingRender = false; clearTimeout(soonT); soonBy = 0;
    startBench();
    const edit = G.canEdit();
    // Admins can switch to Coverage (hours with crew and no manager, store by store). Everyone else sees the bench only;
    // each store's sheet still has its own coverage tile.
    const admin = typeof isAdmin === "function" && isAdmin();
    if (!admin) state.view = "bench";
    container.innerHTML = `<div class="stf">
      <div class="stf-bar lm-thead"><h2 class="stf-title">${state.view === "coverage" ? "Coverage" : "Bench Plan"}</h2>
        ${admin ? `<div class="seg" role="tablist" aria-label="View"><button data-view="bench" role="tab" aria-selected="${state.view !== "coverage"}" class="${state.view !== "coverage" ? "on" : ""}">Bench</button><button data-view="coverage" role="tab" data-tip="Hours with crew on the clock and no manager, store by store.\nOnly admins see this." aria-selected="${state.view === "coverage"}" class="${state.view === "coverage" ? "on" : ""}">Coverage</button></div>` : ""}
        <span class="grow"></span>
      </div>
      ${BENCH.err ? `<div class="stf-note" style="color:var(--bad,#b91c1c)">${esc(BENCH.err)}</div>` : ""}
      ${BENCH.local && G.session() ? `<div class="stf-note" style="color:var(--warn,#b45309)">The shared database isn't connected, so bench edits are only saved in this browser.</div>` : ""}
      ${state.msg ? `<div class="stf-note info">${esc(state.msg)}</div>` : ""}
      <div data-sub style="display:flex;flex-direction:column;gap:12px"></div>
    </div>`;
    const sub = container.querySelector("[data-sub]");
    if (state.view === "coverage") renderCoverage(sub, LM);
    else renderBench(sub, LM);
    container.querySelectorAll("[data-view]").forEach(b => b.addEventListener("click", () => { state.view = b.dataset.view; state.msg = ""; rerenderLast(); }));
    const seed = container.querySelector('[data-act="seed"]');
    if (seed) seed.addEventListener("change", async e => {
      const files = [...e.target.files]; if (!files.length) return;
      try {
        const got = await importBenchFiles(files);
        const r = await seedFromTemplates(got, LM);
        state.msg = `Seeded from ${got.map(f => f.dm).join(", ")}: ${r.codes} people updated, ${r.targets} store targets, ${r.promos} promotions.` +
          (r.noStore.length ? ` Tabs with no matching store: ${r.noStore.join(", ")}.` : "") + (r.unmatched.length ? ` Names not found at their store: ${r.unmatched.slice(0, 8).join(", ")}${r.unmatched.length > 8 ? "…" : ""}.` : "") +
          (!r.codes && !r.promos && !r.unmatched.length ? " The templates have no names or codes filled in yet." : "");
      } catch (err) { state.msg = "Couldn't read that file: " + err.message; }
      rerenderLast();
    });
  }

  // Which Director, District Manager and store Bench Plan has open, so Certifications can open the same one (and back).
  // Where you are (Director, District Manager, store), shared with the other tabs through index.html (setTab).
  // Bench and Coverage keep their own spots; this hands out the one you're looking at and sets both.
  global.LMBenchPlace = {
    get: () => state.view === "coverage" ? { do: state.cdo, dm: state.cdm, store: state.sel } : { do: state.bdo, dm: state.bdm, store: state.bsel },
    set(p) {
      const S = G.session(); state.landed = S ? (S.refId || S.email || S.role || "") : "";   // don't let the first-visit landing undo this
      state.bdo = p.do || ""; state.bdm = p.dm || ""; state.bsel = p.store || ""; state.bpick = ""; state.bf = ""; state.blist = ""; state.bq = "";
      state.cdo = p.do || ""; state.cdm = p.dm || ""; state.sel = p.store || ""; state.q = ""; state.onlyProblems = false;
    }
  };
  // One listener for every hour-by-hour grid, a C-store's included
  if (global.document) document.addEventListener("click", e => { const b = e.target.closest && e.target.closest(".stf [data-heat]"); if (b) { state.heatMode = b.dataset.heat; rerenderLast(); } });
  if (global.document) document.addEventListener("toggle", e => { if (e.target.matches && e.target.matches("[data-covtile]") && state.view !== "coverage") state.covOpen = e.target.open; }, true);   // stays open when the page redraws
  global.renderStaffing = render;
  global.renderStaffingSoon = (c, LM) => { if (!lastMount) return render(c, LM); lastMount = { container: c, LM }; redrawSoon(); };
  global.addEventListener("leadmi-home", redrawSoon);   // closer-store suggestions arrived (closer.js)
  global.LMBench = { docs: () => BENCH.docs, save: saveDoc, start: startBench, loaded: () => BENCH.loaded, isHipo };
  // open one of the lists behind the stat cards from anywhere, at the highest level this person can stand on
  global.LMBenchList = k => { state.view = "bench"; state.blist = k; if (typeof setTab === "function") setTab("staffing"); if (orgReady()) { if (LMOrg.atCs()) LMOrg.setShow("all"); LMOrg.go({}); } rerenderLast(); window.scrollTo({ top: 0 }); };
  global.LeadMiStaffing = { css, history: storeHistory, ghostId, samePerson, normName, inScope, promo: () => PROMO, promoOf, compute, benchModel, parseBenchWorkbook, importBenchFiles, findmiStores, fmNumOf, DEFAULT_TARGETS, _bench: BENCH, csCover, csSheet, csBind, csHold, csCounts, csOut, csLines, onCoverage: () => state.view === "coverage" };

})(window);
