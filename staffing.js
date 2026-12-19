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
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const digits = s => (String(s ?? "").match(/\d+/g) || []).join("");
  const normName = s => {
    s = String(s || "").trim();
    if (s.includes(",")) { const [l, f] = s.split(","); s = f + " " + l; }
    return s.toLowerCase().replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();
  };
  // Same person if first and last tokens match (handles middle names, "Last, First" and nicknames sharing a last name + first initial)
  const samePerson = (a, b) => {
    const x = normName(a).split(" "), y = normName(b).split(" ");
    if (!x[0] || !y[0]) return false;
    const lx = x[x.length - 1], ly = y[y.length - 1];
    return lx === ly && (x[0] === y[0] || x[0][0] === y[0][0]);
  };
  const titleName = s => { s = String(s || "").trim(); if (s.includes(",")) { const [l, f] = s.split(","); s = f.trim() + " " + l.trim(); } return s.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()); };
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
        out[section].push({ name: b, code: String(row[4] ?? "").trim().toUpperCase(), hired: row[2] || null });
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
    const stores = [];
    wb.SheetNames.forEach(n => {
      if (/^(promotions|area bench plan|district bench plan|competency list)$/i.test(n)) return;
      const s = parseBenchSheet(wb.Sheets[n], XLSX);
      if (s) { s.tab = n; stores.push(s); }
    });
    return { dm, fileName, importedAt: Date.now(), stores };
  }

  async function ensureXLSX() {
    if (global.XLSX) return global.XLSX;
    await new Promise((ok, fail) => {
      const s = document.createElement("script");
      s.src = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";
      s.onload = ok; s.onerror = () => fail(new Error("Couldn't load the spreadsheet reader"));
      document.head.appendChild(s);
    });
    return global.XLSX;
  }

  async function importBenchFiles(files) {
    const XLSX = await ensureXLSX();
    const bench = loadBench(); const added = [];
    for (const f of files) {
      const wb = XLSX.read(await f.arrayBuffer(), { type: "array" });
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
    const nDays = from && to ? Math.round((new Date(to + "T00:00:00") - new Date(from + "T00:00:00")) / 864e5) + 1 : 0;

    // per store, per employee
    const stores = {};
    const S = num => stores[num] || (stores[num] = { num, emps: {}, cells: {}, label: "" });
    let longPunches = 0;
    punches.forEach(p => {
      const st = S(p.store);
      if (!st.label) st.label = storeLabelFromPunch(p);
      const e = st.emps[p.empId] || (st.emps[p.empId] = { empId: p.empId, name: titleName((p.first || "") + " " + (p.last || "")), roles: {}, hours: 0, last: "" });
      e.roles[p.role] = (e.roles[p.role] || 0) + (Number(p.hours) || 0);
      e.hours += Number(p.hours) || 0;
      if (p.date > e.last) e.last = p.date;

      // spread the punch across clock hours (minutes on clock per hour slot)
      let a = parseTs(p.inAt), b = parseTs(p.outAt);
      if (a == null || b == null || b <= a) return;
      if ((b - a) / 36e5 > MAX_PUNCH_HOURS) { longPunches++; return; }
      const kind = MGR_ROLES[p.role] ? "mgr" : "crew";
      let t = a;
      while (t < b) {
        const d = new Date(t); d.setMinutes(0, 0, 0);
        const next = d.getTime() + 36e5;
        const mins = (Math.min(next, b) - t) / 6e4;
        const key = isoDay(d.getTime()) + "|" + d.getHours();
        const c = st.cells[key] || (st.cells[key] = { mgr: 0, crew: 0 });
        c[kind] += mins;
        t = next;
      }
    });

    const allNums = new Set([...Object.keys(stores), ...Object.keys(benchByNum)]);
    const rows = [];
    allNums.forEach(num => {
      const st = stores[num] || { num, emps: {}, cells: {}, label: "" };
      const fmS = fm[num], lmS = lmStores[num], bp = benchByNum[num];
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
      const ready = bp ? [...bp.shift, ...bp.hipo, ...bp.tm].filter(x => /^(R|R1)$/.test(x.code)) : [];

      // coverage: slots where crew is on the clock (≥30 crew-minutes) but under 30 manager-minutes
      let gapHours = 0, openHours = 0;
      const gapByDowHour = {};
      const heat = { mgr: [], crew: [], gap: [], n: [] };
      for (let d = 0; d < 7; d++) { heat.mgr.push(Array(24).fill(0)); heat.crew.push(Array(24).fill(0)); heat.gap.push(Array(24).fill(0)); heat.n.push(0); }
      if (from && to) {
        for (let t = new Date(from + "T00:00:00").getTime(); isoDay(t) <= to; t += 864e5) heat.n[new Date(t).getDay()]++;
      }
      Object.entries(st.cells).forEach(([k, c]) => {
        const [day, h] = k.split("|"); const dow = new Date(day + "T00:00:00").getDay(); const hr = +h;
        heat.mgr[dow][hr] += c.mgr / 60; heat.crew[dow][hr] += c.crew / 60;
        if (c.mgr + c.crew >= 30) openHours++;
        if (c.crew >= 30 && c.mgr < 30) { gapHours++; heat.gap[dow][hr]++; gapByDowHour[dow + "|" + hr] = (gapByDowHour[dow + "|" + hr] || 0) + 1; }
      });
      for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) { const n = heat.n[d] || 1; heat.mgr[d][h] /= n; heat.crew[d][h] /= n; }

      const targets = { gm: DEFAULT_TARGETS.gm, agm: DEFAULT_TARGETS.agm, shift: (bp && bp.shiftTarget) || DEFAULT_TARGETS.shift };
      const name = (lmS && String(lmS.name || "").replace(/\s*·?\s*#\s*\d+\s*$/, "").trim()) || (fmS && fmS.fullName.replace(/burger\s*king|#?\s*\d{3,6}/gi, "").replace(/[-•\s]+$|^[-•\s]+/g, "").trim()) || (bp && bp.unit.replace(/#\s*\d+\s*/, "")) || st.label || "Store";
      const dm = (lmS && lmS.dmName) || (fmS && fmS.dmNames.join(", ")) || (bp && bp.dm ? bp.dm + " (bench plan)" : "") || "Unassigned";
      const short = { gm: Math.max(0, targets.gm - gm.length), agm: Math.max(0, targets.agm - agm.length), shift: Math.max(0, targets.shift - shift.length) };
      const status = short.gm ? "bad" : (short.agm || short.shift >= 3) ? "warn" : short.shift ? "watch" : "ok";
      rows.push({ num, name, dm, doName: (lmS && lmS.doName) || "", gm, agm, gmSrc, shift, joined, left, otherSal, crew, targets, short, status, ready, bench: bp || null,
                  hasPunches: !!stores[num], gapHours, openHours, gapByDowHour, heat, empCount: emps.length });
    });

    const rank = { bad: 0, warn: 1, watch: 2, ok: 3 };
    rows.sort((a, b) => a.dm.localeCompare(b.dm) || rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
    return { rows, from, to, hasPrev, prevFrom, prevTo, dataFrom, dataTo, nDays, longPunches, benchFiles: Object.values(bench.files), benchUnmatched, hasFindMi: !!(LM && LM.findmi), hasPunches: punchesAll.length > 0 };
  }

  /* ---------- styles (scoped under .stf, uses the app's CSS variables) ---------- */
  const CSS = `
  .stf{display:flex;flex-direction:column;gap:12px;padding:14px 16px 24px;max-width:1400px;margin:0 auto;width:100%}
  .stf h2.stf-title{font-family:var(--font-display,serif);font-size:1rem;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--navy,#251d7f)}
  .stf .stf-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .stf .stf-bar .grow{flex:1;min-width:0}
  .stf .stf-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}
  .stf .stf-cards .stat .v{font-variant-numeric:tabular-nums}
  .stf .stf-panel{background:var(--surface,#fff);border:1px solid var(--line,#dee1e8);border-top:3px solid var(--navy,#251d7f);border-radius:10px;box-shadow:var(--shadow-sm);overflow:hidden}
  .stf .stf-panel.accent{border-top-color:var(--red,#e8091b)}
  .stf table{width:100%;border-collapse:collapse;font-size:.82rem}
  .stf th{position:sticky;top:0;z-index:1;background:var(--surface-2,#f7f8fb);text-align:left;font-size:.66rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:var(--muted,#64748b);padding:8px 10px;border-bottom:1px solid var(--line,#dee1e8);white-space:nowrap}
  .stf td{padding:8px 10px;border-bottom:1px solid var(--line,#dee1e8);vertical-align:middle}
  .stf td.n,.stf th.n{text-align:center;font-variant-numeric:tabular-nums}
  .stf tr.stf-dm td{background:var(--tint,#eef0fb);font-weight:800;color:var(--navy-800,#1b1660);font-size:.76rem}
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
  .stf .stf-legend{display:flex;gap:14px;flex-wrap:wrap;font-size:.72rem;color:var(--muted,#64748b);align-items:center}
  .stf .stf-legend i{display:inline-block;width:12px;height:12px;border-radius:3px;vertical-align:-2px;margin-right:4px}
  .stf .stf-empty{padding:36px 20px;text-align:center;color:var(--muted,#64748b);font-size:.85rem}
  .stf .stf-note{font-size:.74rem;color:var(--muted,#64748b);line-height:1.45}
  .stf .stf-note.info{color:var(--info,#1d4ed8)}
  .stf .stf-bar select,.stf .stf-bar input[type=date],.stf .stf-bar input[type=search]{font-size:.8rem;padding:6px 8px;border:1px solid var(--line-2,#cbd5e1);border-radius:7px;background:var(--surface,#fff);height:32px}
  .stf .stf-bar label.chk{display:inline-flex;align-items:center;gap:5px;font-size:.76rem;font-weight:600;color:var(--ink-2,#334155)}
  .stf .stf-scroll{max-height:62vh;overflow:auto}
  `;

  /* ---------- rendering ---------- */
  const state = { dm: "", q: "", sel: "", from: "", to: "", heatMode: "mgr", onlyProblems: false, msg: "" };

  function pips(have, target) {
    let h = "";
    const n = Math.max(have, target);
    for (let i = 0; i < n; i++) h += `<span class="stf-pip ${i < Math.min(have, target) ? "on" : i < have ? "over" : ""}"></span>`;
    return `<span class="stf-pips" aria-hidden="true">${h}</span>`;
  }
  function countCell(list, target) {
    const n = list.length, cls = n >= target ? "" : "c-bad";
    const names = list.map(m => m.name + (m.guess ? "?" : "")).join(", ");
    return `<td class="n"><b class="${cls}" style="${n < target ? "color:var(--bad,#b91c1c)" : ""}">${n}/${target}</b>${names ? `<div class="stf-who" title="${esc(names)}">${esc(names)}</div>` : `<div class="stf-who" style="color:var(--bad,#b91c1c)">Open</div>`}</td>`;
  }
  const STATUS_TXT = { bad: "No GM", warn: "Short", watch: "Thin bench", ok: "On target" };

  function statusChip(r) {
    let t = STATUS_TXT[r.status];
    if (r.status === "warn") t = r.short.agm ? "No AGM" : `Short ${r.short.shift} shift`;
    if (r.status === "watch") t = `Short ${r.short.shift} shift`;
    return `<span class="pill ${{ bad: "bad", warn: "warn", watch: "info", ok: "ok" }[r.status]}">${esc(t)}</span>`;
  }

  function overview(res) {
    const rows = res.rows.filter(r => r.hasPunches || r.bench);
    const withP = rows.filter(r => r.hasPunches);
    const gmOpen = withP.filter(r => r.short.gm).length, agmOpen = withP.filter(r => r.short.agm).length;
    const shiftHave = withP.reduce((a, r) => a + Math.min(r.shift.length, r.targets.shift), 0), shiftTgt = withP.reduce((a, r) => a + r.targets.shift, 0);
    const gaps = withP.reduce((a, r) => a + r.gapHours, 0);
    return `<div class="stf-cards">
      <div class="stat"><div class="l">Stores</div><div class="v">${withP.length}</div><div class="s">with punches ${res.from ? fmtDay(res.from) + " – " + fmtDay(res.to) : ""}</div></div>
      <div class="stat ${gmOpen ? "bad" : "ok"}"><div class="l">GM seats open</div><div class="v" style="color:${gmOpen ? "var(--bad,#b91c1c)" : "var(--ok,#15803d)"}">${gmOpen}</div><div class="s">target 1 per store</div></div>
      <div class="stat ${agmOpen ? "warn" : "ok"}"><div class="l">AGM seats open</div><div class="v" style="color:${agmOpen ? "var(--warn,#b45309)" : "var(--ok,#15803d)"}">${agmOpen}</div><div class="s">target 1 per store</div></div>
      <div class="stat"><div class="l">Shift managers</div><div class="v">${shiftHave}<span class="stf-muted" style="font-size:1rem">/${shiftTgt}</span></div><div class="s">${shiftTgt - shiftHave} seats to fill to target</div></div>
      <div class="stat ${gaps ? "bad" : "ok"}"><div class="l">Hours without a manager</div><div class="v" style="color:${gaps ? "var(--bad,#b91c1c)" : "var(--ok,#15803d)"}">${gaps.toLocaleString()}</div><div class="s">crew on the clock, no manager</div></div>
    </div>`;
  }

  function table(res) {
    let rows = res.rows.filter(r => r.hasPunches || r.bench);
    if (state.dm) rows = rows.filter(r => r.dm === state.dm);
    if (state.q) { const q = state.q.toLowerCase(); rows = rows.filter(r => (r.name + " " + r.num + " " + r.dm).toLowerCase().includes(q)); }
    if (state.onlyProblems) rows = rows.filter(r => r.status !== "ok");
    if (!rows.length) return `<div class="stf-empty">No stores match.</div>`;
    let h = `<div class="stf-scroll"><table><thead><tr><th>Store</th><th class="n">GM</th><th class="n">AGM</th><th class="n">Shift managers</th><th class="n">Bench ready</th><th class="n">Crew</th><th class="n" title="Clock hours with crew punched in and no manager on the clock">Hrs w/o mgr</th><th>Status</th></tr></thead><tbody>`;
    let lastDm = null;
    rows.forEach(r => {
      if (r.dm !== lastDm) {
        const grp = rows.filter(x => x.dm === r.dm);
        const s = grp.reduce((a, x) => a + Math.min(x.shift.length, x.targets.shift), 0), t = grp.reduce((a, x) => a + x.targets.shift, 0);
        h += `<tr class="stf-dm"><td colspan="8">District Manager: ${esc(r.dm)} <span class="stf-muted" style="font-weight:600">· ${grp.length} store${grp.length === 1 ? "" : "s"} · shift managers ${s}/${t}</span></td></tr>`;
        lastDm = r.dm;
      }
      h += `<tr class="stf-row ${state.sel === r.num ? "sel" : ""}" data-num="${esc(r.num)}">
        <td><b>${esc(r.name)}</b> <span class="stf-muted">#${esc(r.num || "—")}</span>${!r.hasPunches ? ` <span class="pill na">no punches</span>` : ""}</td>
        ${countCell(r.gm, r.targets.gm)}${countCell(r.agm, r.targets.agm)}
        <td class="n">${pips(r.shift.length, r.targets.shift)}<b>${r.shift.length}</b><span class="stf-muted">/${r.targets.shift}</span>${r.joined.length || r.left.length ? `<div class="stf-who" title="Compared with ${esc(fmtDay(res.prevFrom))} – ${esc(fmtDay(res.prevTo))}">${r.joined.length ? `<span style="color:var(--ok,#15803d)">+${r.joined.length} joined</span> ` : ""}${r.left.length ? `<span style="color:var(--bad,#b91c1c)">−${r.left.length} left</span>` : ""}</div>` : ""}</td>
        <td class="n">${r.bench ? (r.ready.length ? `<b>${r.ready.length}</b>` : `<span class="stf-muted">0</span>`) : `<span class="stf-muted" title="No bench plan imported for this store">—</span>`}</td>
        <td class="n">${r.crew.length}</td>
        <td class="n">${r.hasPunches ? (r.gapHours ? `<b style="color:var(--bad,#b91c1c)">${r.gapHours}</b>` : `<span style="color:var(--ok,#15803d)">0</span>`) : "—"}</td>
        <td>${statusChip(r)}</td></tr>`;
    });
    return h + `</tbody></table></div>`;
  }

  function heatColor(v, max, kind) {
    if (v <= 0.02) return "transparent";
    const a = Math.min(1, 0.12 + 0.88 * (v / (max || 1)));
    return kind === "crew" ? `rgba(14,116,144,${a})` : kind === "gap" ? `rgba(232,9,27,${a})` : `rgba(37,29,127,${a})`;
  }

  function detail(r, res) {
    if (!r) return "";
    const person = (m, extra) => `<div class="stf-person"><span>${esc(m.name)}${m.guess ? ' <span class="pill info" title="Guessed from salaried punches; FindMi has no GM/AGM for this store">guess</span>' : ""}${m.train ? ' <span class="pill train">training</span>' : ""}</span><span class="h">${extra}</span></div>`;
    const mgrLine = (list, title, target) => `<div class="stf-sec"><h4><span>${title}</span><span>${list.length}/${target}</span></h4>${list.length ? list.map(m => person(m, m.onClock === false ? '<span style="color:var(--warn,#b45309)">no punches</span>' : (m.hours || 0).toFixed(1) + " h")).join("") : '<div class="stf-person" style="color:var(--bad,#b91c1c)">Open seat</div>'}</div>`;
    const benchSec = r.bench ? `<div class="stf-sec"><h4><span>Bench plan · ${esc(r.bench.dm)}</span><span>${r.ready.length} ready</span></h4>${
      [...r.bench.shift.map(x => ({ ...x, s: "Shift" })), ...r.bench.hipo.map(x => ({ ...x, s: "High potential" })), ...r.bench.tm.map(x => ({ ...x, s: "Team member" }))].filter(x => x.code).map(x => `<div class="stf-person"><span>${esc(titleName(x.name))} <span class="stf-muted">· ${x.s}</span></span><span class="pill ${/^(R|R1)$/.test(x.code) ? "ok" : x.code === "AR" ? "bad" : "watch"}">${esc(CODE_LABEL[x.code] || x.code)}</span></div>`).join("") || '<div class="stf-note">No names filled in on this store\'s tab yet.</div>'}</div>`
      : `<div class="stf-sec"><h4><span>Bench plan</span></h4><div class="stf-note">No Bench Planning Template covers this store. Import the District Manager's file to set targets and see who is ready.</div></div>`;

    const H = r.heat, mode = state.heatMode;
    const grid = mode === "gap" ? H.gap : mode === "crew" ? H.crew : H.mgr;
    let max = 0; grid.forEach(row => row.forEach(v => { if (v > max) max = v; }));
    let hm = `<div class="stf-heat"><div></div>${Array.from({ length: 24 }, (_, h) => `<div class="hd">${h % 3 === 0 ? hourLabel(h) : ""}</div>`).join("")}`;
    [1, 2, 3, 4, 5, 6, 0].forEach(d => {
      hm += `<div class="rl">${DOW[d]}</div>`;
      for (let h = 0; h < 24; h++) {
        const v = grid[d][h], g = H.gap[d][h], m = H.mgr[d][h], c = H.crew[d][h];
        const tip = `${DOW[d]} ${hourLabel(h)}m–${hourLabel((h + 1) % 24)}m · avg ${m.toFixed(1)} managers, ${c.toFixed(1)} crew on the clock${g ? ` · no manager on ${g} of ${H.n[d]} ${DOW[d]}s` : ""}`;
        const txt = mode === "gap" ? (v ? v : "") : v >= 0.05 ? (v >= 10 ? Math.round(v) : v.toFixed(1)) : "";
        const dark = mode === "gap" ? v / (max || 1) > 0.5 : v / (max || 1) > 0.5;
        hm += `<div class="c ${mode !== "gap" && g ? "gap" : ""}" title="${esc(tip)}" style="background:${heatColor(v, max, mode)};color:${dark ? "#fff" : "var(--ink-2,#334155)"}">${txt}</div>`;
      }
    });
    hm += `</div>`;
    const worst = Object.entries(r.gapByDowHour).sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([k, n]) => { const [d, h] = k.split("|"); return `${DOW[d]} ${hourLabel(+h)}m (${n}×)`; });

    const shiftList = r.shift.map(e => person(e, e.hours.toFixed(1) + " h · last " + fmtDay(e.last))).join("") || '<div class="stf-person" style="color:var(--bad,#b91c1c)">None on the clock</div>';
    const other = r.otherSal.length ? `<div class="stf-sec"><h4><span>Other salaried on the clock</span><span>${r.otherSal.length}</span></h4>${r.otherSal.map(e => person(e, e.hours.toFixed(1) + " h")).join("")}<div class="stf-note">Salaried punches that FindMi doesn't list as this store's GM or AGM (could be an MIT, a cover manager, or FindMi needs updating).</div></div>` : "";

    return `<div class="stf-detail">
      <div class="stf-panel accent">
        <div class="stf-sec stf-head"><h3>${esc(r.name)} <span class="stf-muted" style="font-weight:600">#${esc(r.num)}</span></h3><div class="stf-note">District Manager: ${esc(r.dm)}${r.gmSrc ? ` · GM/AGM from ${esc(r.gmSrc)}` : ""}</div></div>
        ${mgrLine(r.gm, "General Manager", r.targets.gm)}${mgrLine(r.agm, "Assistant GM", r.targets.agm)}
        <div class="stf-sec"><h4><span>Shift managers on the clock</span><span>${r.shift.length}/${r.targets.shift}</span></h4>${shiftList}${res.hasPrev || r.joined.length || r.left.length ? `<div class="stf-note" style="margin-top:6px">${r.joined.length ? `<b style="color:var(--ok,#15803d)">Joined:</b> ${esc(r.joined.map(e => e.name + " (" + e.why + ")").join(", "))}<br>` : ""}${r.left.length ? `<b style="color:var(--bad,#b91c1c)">Left:</b> ${esc(r.left.map(e => e.name + " (" + e.why + ")").join(", "))}` : ""}${!r.joined.length && !r.left.length ? "No manager changes this period." : ""}</div>` : ""}</div>
        ${other}${benchSec}
      </div>
      <div class="stf-panel">
        <div class="stf-sec"><div class="stf-bar"><h4 style="margin:0" class="grow"><span>Hour-by-hour coverage · average per ${res.from ? fmtDay(res.from) + " – " + fmtDay(res.to) : "day"}</span></h4>
          <div class="seg" role="tablist"><button data-heat="mgr" class="${mode === "mgr" ? "on" : ""}">Managers</button><button data-heat="crew" class="${mode === "crew" ? "on" : ""}">Crew</button><button data-heat="gap" class="${mode === "gap" ? "on" : ""}">No-manager hours</button></div></div></div>
        <div class="stf-sec">${r.hasPunches ? hm : '<div class="stf-empty">No punches for this store in the selected dates.</div>'}</div>
        <div class="stf-sec stf-legend">
          ${mode === "gap" ? `<span><i style="background:rgba(232,9,27,.8)"></i>Number of days that hour had crew on the clock and no manager</span>` :
            `<span><i style="background:${mode === "crew" ? "rgba(14,116,144,.8)" : "rgba(37,29,127,.8)"}"></i>Average ${mode === "crew" ? "crew" : "managers (GM, AGM, shift)"} on the clock</span><span><i style="outline:2px solid var(--red,#e8091b);outline-offset:-2px"></i>At least one day with crew and no manager</span>`}
        </div>
        <div class="stf-sec"><h4><span>Where coverage breaks</span><span>${r.gapHours} hrs</span></h4>${worst.length ? `<div class="stf-note" style="font-size:.8rem;color:var(--ink-2,#334155)">Most often uncovered: ${esc(worst.join(" · "))}</div>` : '<div class="stf-note">A manager was on the clock every hour crew was working.</div>'}
          <div class="stf-note" style="margin-top:6px">An hour counts as "no manager" when crew logged 30+ minutes in it and managers (GM, AGM, shift) logged under 30.</div></div>
      </div>
    </div>`;
  }

  function benchBar(res) {
    const files = res.benchFiles;
    const txt = files.length ? `Bench plans: ${files.map(f => `<b>${esc(f.dm)}</b> (${f.stores.length} store${f.stores.length === 1 ? "" : "s"})`).join(", ")}${res.benchUnmatched.length ? ` · <span style="color:var(--warn,#b45309)">${res.benchUnmatched.length} tab${res.benchUnmatched.length === 1 ? "" : "s"} without a store number (${esc(res.benchUnmatched.map(s => s.unit).join(", "))})</span>` : ""}` : "No Bench Planning Templates imported yet. Targets default to 1 GM, 1 AGM and 6 shift managers per store.";
    return `<div class="stf-note">${txt}</div>`;
  }

  function render(container, LM) {
    if (!document.getElementById("stf-css")) { const s = document.createElement("style"); s.id = "stf-css"; s.textContent = CSS; document.head.appendChild(s); }
    const res = compute(LM, state.custom ? { from: state.from, to: state.to } : {});
    if (!state.custom) { state.from = res.from; state.to = res.to; }   // follow the latest period as new exports arrive
    const dms = [...new Set(res.rows.filter(r => r.hasPunches || r.bench).map(r => r.dm))].sort();
    if (state.dm && !dms.includes(state.dm)) state.dm = "";
    const sel = res.rows.find(r => r.num === state.sel);

    container.innerHTML = `<div class="stf">
      <div class="stf-bar"><h2 class="stf-title grow">Store staffing</h2>
        <label class="btn" style="cursor:pointer">⬆ Import bench plans<input type="file" accept=".xlsx,.xls" multiple hidden data-act="bench"></label>
        ${res.benchFiles.length ? `<button class="btn" data-act="clearbench" title="Forget imported bench plans">Clear bench plans</button>` : ""}
      </div>
      ${!res.hasPunches ? `<div class="stf-panel"><div class="stf-empty">Import <b>TimePunches.csv</b> to see staffing. Bench plans can be imported now and will be matched by store number.</div></div>` : ""}
      ${res.hasPunches ? overview(res) : ""}
      <div class="stf-bar">
        <select data-act="dm"><option value="">All District Managers</option>${dms.map(d => `<option ${d === state.dm ? "selected" : ""}>${esc(d)}</option>`).join("")}</select>
        <input type="search" placeholder="Search store…" value="${esc(state.q)}" data-act="q">
        <label class="chk"><input type="checkbox" data-act="probs" ${state.onlyProblems ? "checked" : ""}> Only stores below target</label>
        <span class="grow"></span>
        <span class="stf-note">Punches</span>
        <input type="date" data-act="from" value="${esc(state.from)}" min="${esc(res.dataFrom)}" max="${esc(res.dataTo)}">
        <span class="stf-note">to</span>
        <input type="date" data-act="to" value="${esc(state.to)}" min="${esc(res.dataFrom)}" max="${esc(res.dataTo)}">
        ${state.custom ? `<button class="btn" data-act="latest">Latest 2 weeks</button>` : ""}
      </div>
      ${benchBar(res)}${state.msg ? `<div class="stf-note" style="color:var(--info,#1d4ed8)">${esc(state.msg)}</div>` : ""}
      <div class="stf-panel">${table(res)}</div>
      ${sel ? detail(sel, res) : res.hasPunches ? `<div class="stf-note">Select a store to see its managers, bench and hour-by-hour coverage.</div>` : ""}
      <div class="stf-note">GM and AGM come from FindMi${res.hasFindMi ? "" : " (not loaded, so they're guessed from salaried punches)"}. Shift managers are people who punched in as Mgmt Hrly at the store in the selected dates. ${res.longPunches ? `${res.longPunches} punch${res.longPunches === 1 ? "" : "es"} over ${MAX_PUNCH_HOURS} hours (likely missed punch-outs) are left out of coverage.` : ""}</div>
    </div>`;

    const rerender = () => render(container, LM);
    container.querySelectorAll("tr.stf-row").forEach(tr => tr.addEventListener("click", () => { state.sel = state.sel === tr.dataset.num ? "" : tr.dataset.num; rerender(); }));
    container.querySelectorAll("[data-heat]").forEach(b => b.addEventListener("click", () => { state.heatMode = b.dataset.heat; rerender(); }));
    const on = (act, ev, fn) => { const el = container.querySelector(`[data-act="${act}"]`); if (el) el.addEventListener(ev, fn); };
    on("dm", "change", e => { state.dm = e.target.value; rerender(); });
    on("q", "input", e => { state.q = e.target.value; const pos = e.target.selectionStart; rerender(); const q = container.querySelector('[data-act="q"]'); q.focus(); q.setSelectionRange(pos, pos); });
    on("probs", "change", e => { state.onlyProblems = e.target.checked; rerender(); });
    on("from", "change", e => { state.custom = true; state.from = e.target.value || res.dataFrom; rerender(); });
    on("to", "change", e => { state.custom = true; state.to = e.target.value || res.dataTo; rerender(); });
    on("latest", "click", () => { state.custom = false; rerender(); });
    on("bench", "change", async e => {
      const files = [...e.target.files]; if (!files.length) return;
      try { const got = await importBenchFiles(files); state.msg = `Imported ${got.map(f => f.dm + " (" + f.stores.length + " stores)").join(", ")}.`; }
      catch (err) { state.msg = "Couldn't read that file: " + err.message; }
      rerender();
    });
    on("clearbench", "click", () => { saveBench({ files: {} }); rerender(); });
  }

  global.renderStaffing = render;
  global.LeadMiStaffing = { compute, parseBenchWorkbook, importBenchFiles, findmiStores, DEFAULT_TARGETS };

})(window);
