/* ============================================================
   LeadMi · Labor view
   Hours, overtime, estimated labor cost and headcount by role per store,
   from the Payroll.csv and TimePunches.csv exports.

   Depends on the core page's globals: $, esc, digits, toast, tree, storeIndex,
   resolveStore, findmi, personName.
   Publishes window.LM (shared data contract, see README) and fires
   "leadmi-data" on window after any import or FindMi load.
   Labor data stays in this browser (IndexedDB); it is not written to Firestore.
   ============================================================ */
(function () {
  "use strict";

  const OT_WEEK_START = 1;              // 0 = Sunday, 1 = Monday. Used only to estimate OT for partial date ranges.
  const OT_THRESHOLD = 40;
  const OT_MULT = 1.5;
  const OT_WARN_PCT = 3, OT_BAD_PCT = 6; // OT hours as % of hourly hours

  const ROLES = [
    { key: "Crew",        label: "Crew",          color: "var(--r-crew)" },
    { key: "Mgmt Hrly",   label: "Hourly mgmt",   color: "var(--r-hmgt)" },
    { key: "Manager",     label: "Manager",       color: "var(--r-mgr)" },
    { key: "Mgmt Salary", label: "Salaried mgmt", color: "var(--r-sal)" }
  ];
  const ROLE = {}; ROLES.forEach(r => ROLE[r.key] = r);
  function roleKey(v) { v = String(v || "").trim(); if (ROLE[v]) return v; if (/salar/i.test(v)) return "Mgmt Salary"; if (/hr|hourly/i.test(v) && /mg|man/i.test(v)) return "Mgmt Hrly"; if (/manager/i.test(v)) return "Manager"; return "Crew"; }

  const LM = window.LM = window.LM || { payroll: [], punches: [], range: null, findmi: null, stores: {}, importedAt: null, files: {} };
  const ui = { from: "", to: "", dm: "", q: "", sort: "dm", dir: 1, sel: null, open: new Set(), showEv: false, showChk: false };   // open = District Manager groups expanded in the store table
  let cache = null;   // compute() result for the current filters (without DM/search filters)

  /* ---------- styles (scoped under .lab) ---------- */
  const css = `
  :root { --r-crew: #257de0; --r-hmgt: #f47230; --r-mgr: #00b894; --r-sal: #f2a600; }
  .implog { margin-top: 10px; font-size: .76rem; border: 1px solid var(--line, #e2e8f0); border-radius: 8px; padding: 6px 10px; }
  .implog summary { cursor: pointer; font-weight: 700; }
  .implog-body { max-height: 220px; overflow: auto; margin: 6px 0; }
  .implog .il { display: flex; gap: 8px; padding: 3px 0; border-top: 1px dashed var(--line, #e2e8f0); }
  .implog .il .ic { width: 14px; flex: none; text-align: center; font-weight: 800; }
  .implog .il.ok .ic { color: var(--ok, #15803d); } .implog .il.warn .ic { color: var(--warn, #b45309); } .implog .il.error .ic { color: var(--bad, #b91c1c); }
  .implog .il.error > div > div:first-child { color: var(--bad, #b91c1c); font-weight: 700; }
  .implog .dt { color: var(--muted); white-space: pre-wrap; font-family: ui-monospace, Menlo, monospace; font-size: .7rem; }
  .lab .filters { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; margin-bottom: 12px; }
  .lab .filters .fg { display: flex; flex-direction: column; gap: 3px; margin: 0; }
  .lab .filters label { font-size: .64rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; color: var(--muted); }
  .lab .filters input, .lab .filters select { padding: 6px 8px; font-size: .85rem; }
  .lab .src-note { font-size: .74rem; color: var(--muted); margin-left: auto; align-self: center; }
  .lab .layout2 { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; }
  @media (min-width: 1100px) { .lab .layout2.has-detail { grid-template-columns: minmax(0, 1fr) 540px; } }
  .lab .card { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow-sm); padding: 12px 14px; margin-bottom: 14px; min-width: 0; }
  .lab .card h2 { font-family: var(--font-display); font-size: .82rem; letter-spacing: .05em; text-transform: uppercase; color: var(--navy); margin-bottom: 8px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .lab .card h2 .r { margin-left: auto; font-family: var(--font-sans); text-transform: none; letter-spacing: 0; font-size: .74rem; color: var(--muted); font-weight: 600; }
  .lab .legend { display: flex; gap: 12px; flex-wrap: wrap; font-size: .74rem; color: var(--ink-2); }
  .lab .legend span { display: inline-flex; align-items: center; gap: 5px; }
  .lab .legend i { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }
  .lab .chart-wrap { position: relative; }
  .lab .chart-wrap svg { display: block; width: 100%; height: auto; overflow: visible; }
  .lab .chart-wrap .ax { font-size: 10px; fill: var(--muted); font-family: var(--font-sans); }
  .lab .chart-wrap .grid { stroke: var(--line); stroke-width: 1; }
  .lab .chart-wrap .hit { fill: transparent; }
  .lab .chart-wrap .hit:hover { fill: rgba(37,29,127,.05); }
  .lab .tip { position: absolute; pointer-events: none; background: var(--navy-900); color: #fff; border-radius: 8px; padding: 7px 10px; font-size: .74rem; line-height: 1.45; box-shadow: var(--shadow-md); white-space: nowrap; display: none; z-index: 5; }
  .lab .tip .row { display: flex; align-items: center; gap: 6px; }
  .lab .tip i { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }
  .lab .tip .num { margin-left: auto; padding-left: 12px; font-variant-numeric: tabular-nums; }
  .lab .tbl-wrap { overflow: auto; max-width: 100%; }
  .lab table.t { width: 100%; border-collapse: collapse; font-size: .8rem; font-variant-numeric: tabular-nums; }
  .lab table.t th { position: sticky; top: 0; background: var(--surface-2); text-align: right; font-size: .64rem; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); padding: 7px 8px; border-bottom: 1px solid var(--line-2); white-space: nowrap; cursor: pointer; user-select: none; }
  .lab table.t th.l, .lab table.t td.l { text-align: left; }
  .lab table.t th.sorted { color: var(--navy); }
  .lab table.t td { padding: 6px 8px; border-bottom: 1px solid var(--line); text-align: right; white-space: nowrap; }
  .lab table.t tr.st { cursor: pointer; }
  .lab table.t tr.st:hover td { background: var(--tint); }
  .lab table.t tr.st.sel td { background: var(--tint-2); }
  .lab table.t tr.grp td { background: var(--surface-2); font-weight: 800; color: var(--navy); border-top: 2px solid var(--line-2); }
  .lab table.t tr.grp.tog { cursor: pointer; } .lab table.t tr.grp.tog:hover td { filter: brightness(.97); }
  .lab table.t tr.grp .car { display: inline-block; width: 14px; color: var(--muted); }
  .lab table.t tr.grp td .sub { font-weight: 600; color: var(--muted); font-size: .72rem; }
  .lab table.t tr.tot td { font-weight: 800; border-top: 2px solid var(--navy); }
  .lab .sname { font-weight: 700; } .lab .snum { font-size: .7rem; color: var(--muted); margin-left: 4px; }
  .roledot { width: 8px; height: 8px; border-radius: 2px; display: inline-block; margin-right: 5px; vertical-align: middle; }
  .lab .ldetail { background: var(--surface); border: 1px solid var(--line); border-top: 3px solid var(--red); border-radius: 12px; box-shadow: var(--shadow-md); padding: 14px; position: sticky; top: 72px; align-self: start; max-height: calc(100dvh - 90px); overflow: auto; }
  .lab .ldetail .dh { display: flex; align-items: flex-start; gap: 8px; }
  .lab .ldetail .ttl { font-size: 1.1rem; font-weight: 800; }
  .lab .ldetail table.t { font-size: .76rem; } .lab .ldetail table.t td, .lab .ldetail table.t th { padding: 5px 4px; }
  .lab .mini { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 10px 0; }
  .lab .mini > div { background: var(--surface-2); border-radius: 8px; padding: 7px 9px; }
  .lab .mini .l { font-size: .6rem; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
  .lab .mini .v { font-size: 1.05rem; font-weight: 800; font-variant-numeric: tabular-nums; }
  .lab .muted { color: var(--muted); }
  .lab .empty-card h3 { font-family: var(--font-display); color: var(--navy); letter-spacing: .05em; text-transform: uppercase; font-size: .95rem; margin-bottom: 6px; }
  .imp-file { display: flex; gap: 8px; align-items: center; padding: 7px 0; border-bottom: 1px solid var(--line); font-size: .82rem; }
  .imp-file .k { font-weight: 800; color: var(--navy); min-width: 90px; }
  .lbr { display: flex; gap: 8px; flex-wrap: wrap; font-size: .7rem; color: var(--ink-2); margin-top: 6px; padding-top: 6px; border-top: 1px dashed var(--line); }
  .lbr b { font-variant-numeric: tabular-nums; }
  .hrgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(600px, 1fr)); gap: 0 18px; font-size: .74rem; }
  .hrgrid .r { display: grid; grid-template-columns: 18px minmax(0, 1fr) 14px minmax(0, 1fr) minmax(0, .8fr); gap: 6px; align-items: baseline; padding: 2px 4px; border-bottom: 1px solid var(--line); line-height: 1.25; }
  .hrgrid .r > * { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hrgrid .r .why { grid-column: 2 / -1; font-size: .66rem; color: var(--muted); margin-top: -2px; }
  .hrgrid .h { font-weight: 800; color: var(--navy); font-size: .66rem; text-transform: uppercase; letter-spacing: .04em; border-bottom: 2px solid var(--line); }
  .hrgrid .pill { font-size: .6rem; padding: 0 6px; }
  .hrgrid.one { grid-template-columns: 1fr; }
  .hrdm { display: grid; grid-template-columns: repeat(auto-fill, minmax(600px, 1fr)); gap: 12px 18px; align-items: start; }
  .hrdm section { border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px 4px; background: var(--surface); }
  .hrdm h4 { font-family: var(--font-display); color: var(--navy); font-size: .82rem; letter-spacing: .03em; margin: 0 0 4px; padding-bottom: 4px; border-bottom: 2px solid var(--navy); }
  .hrdm h4 span { font-family: inherit; font-weight: 500; color: var(--muted); font-size: .7rem; letter-spacing: 0; margin-left: 6px; }
  @media (max-width: 700px) { .hrdm { grid-template-columns: 1fr; } }
  .fixbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: .9rem; color: var(--navy); } .fixbar .r { margin-left: auto; }
  .fixdo { margin: 8px 0 18px; } .fixdo > h3 { font-size: .95rem; color: var(--navy); margin: 0 0 6px; } .fixdo > h3 span { font-weight: 500; font-size: .78rem; color: var(--muted); margin-left: 6px; }
  .fixdo .hrdm { grid-template-columns: repeat(auto-fill, minmax(min(100%, 540px), 1fr)); } .fixdo section { padding: 8px 12px 6px; }
  .fixr { display: grid; gap: 1px 10px; align-items: baseline; padding: 5px 0; border-bottom: 1px solid var(--line); font-size: .82rem; line-height: 1.3; } .fixr:last-child { border-bottom: 0; }
  .fixr > * { min-width: 0; overflow-wrap: anywhere; }
  .fixr.sp { grid-template-columns: minmax(0, 1fr) 16px minmax(0, 1fr) minmax(0, .95fr); } .fixr.no { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } .fixr.zip { grid-template-columns: minmax(0, 1.25fr) minmax(0, .9fr) minmax(0, 1.2fr); } .fixr .sub { white-space: nowrap; }
  .fixr.h { font-size: .68rem; font-weight: 800; color: var(--muted); padding: 2px 0; } .fixr .why { grid-column: 1 / -1; font-size: .72rem; color: var(--muted); } .fixr .why:empty { display: none; }
  .fixr .who { display: inline; background: none; border: 0; padding: 0; font: inherit; font-weight: 700; color: var(--ink); text-align: left; cursor: pointer; } .fixr .who:hover { text-decoration: underline; }
  /* the buttons sit outside the card's border, so a screenshot of the card leaves them out */
  .fixok .hrdm { grid-template-columns: repeat(auto-fill, minmax(min(100%, 580px), 1fr)); } .fixok section { margin-right: 124px; } .fixok .fixr { position: relative; } .fixok .fixr.zip { grid-template-columns: minmax(0, 1.12fr) minmax(0, .8fr) minmax(0, 1.28fr); }
  .fixok .okb { position: absolute; left: calc(100% + 22px); top: 50%; transform: translateY(-50%); white-space: nowrap; }
  .fixsaid { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 6px 0; font-size: .85rem; color: var(--ok, #047857); }
  @media (max-width: 700px) { .fixok section { margin-right: 0; } .fixok .okb { position: static; transform: none; grid-column: 1 / -1; justify-self: start; margin: 4px 0 2px; min-height: 36px; } }
  .fixmore summary { cursor: pointer; font-weight: 700; color: var(--navy); font-size: .85rem; }
  @media (max-width: 700px) { .fixr { font-size: .78rem; gap: 1px 6px; } }
  @media (max-width: 700px) { .hrgrid { grid-template-columns: 1fr; } }
  @media (max-width: 700px) { .lab .src-note { text-align: left; margin-left: 0; } }`;
  const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);

  /* ---------- formatting ---------- */
  const nf0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
  const h1 = v => nf1.format(v || 0);
  const pct = (a, b) => b ? (a / b) * 100 : 0;
  function isoDate(mdy) { const m = String(mdy || "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); return m ? m[3] + "-" + m[1].padStart(2, "0") + "-" + m[2].padStart(2, "0") : ""; }
  function hhmm(t) { const m = String(t || "").trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?$/i); if (!m) return ""; let h = +m[1]; const ap = (m[3] || "").toUpperCase(); if (ap === "PM" && h < 12) h += 12; if (ap === "AM" && h === 12) h = 0; return String(h).padStart(2, "0") + ":" + m[2]; }
  function dayLabel(iso, long) { const d = new Date(iso + "T12:00:00"); return d.toLocaleDateString("en-US", long ? { weekday: "short", month: "short", day: "numeric" } : { month: "numeric", day: "numeric" }); }
  const WEEKOF = {};   // asked for every punch, but there are only a few dozen dates
  function weekStart(iso) { if (WEEKOF[iso]) return WEEKOF[iso]; const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() - (d.getDay() - OT_WEEK_START + 7) % 7); return (WEEKOF[iso] = d.toISOString().slice(0, 10)); }
  function niceName(last, first) { return window.cleanName(((first || "") + " " + (last || "")).trim()); }
  function payName(n) { const p = String(n || "").split(","); return p.length > 1 ? niceName(p[0].trim(), p.slice(1).join(",").trim()) : niceName(n, ""); }
  const otClass = p => p >= OT_BAD_PCT ? "bad" : p >= OT_WARN_PCT ? "warn" : "ok";

  /* ---------- CSV ---------- */
  function parseCSV(text) {
    const rows = []; let row = [], f = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === ",") { row.push(f); f = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); f = ""; if (row.length > 1 || row[0] !== "") rows.push(row); row = []; }
      else f += c;
    }
    if (f !== "" || row.length) { row.push(f); rows.push(row); }
    if (!rows.length) return [];
    const head = rows[0].map(h => h.replace(/^\uFEFF/, "").trim());
    return rows.slice(1).map(r => { const o = {}; head.forEach((h, i) => o[h] = (r[i] == null ? "" : r[i]).trim()); return o; });
  }
  function detectKind(rows) {
    const k = rows.length ? Object.keys(rows[0]) : [];
    if (k.includes("Punch In Time") && k.includes("Business Date")) return "punches";
    if (k.includes("PayRate") && k.includes("RegularHours")) return "payroll";
    return null;
  }
  // Does a file with these sheets (the top rows are enough) belong to the labor import? The HR report comes as a workbook, the RTI files as .csv.
  function isLabor(sheets, book) {
    const h = ((sheets[0] || [])[0] || []).map(x => String(x == null ? "" : x).replace(/^\uFEFF/, "").trim());
    return book ? isHrReport(h) : !!detectKind([Object.fromEntries(h.map(x => [x, ""]))]);
  }
  const isHrReport = h => ["Legal_Lastname", "Hire_Date", "Seniority_Date"].every(x => h.includes(x));
  function normPayroll(rows) {
    return rows.filter(r => r.Store).map(r => ({
      store: digits(r.Store), empId: String(r.EmployeeExtRef || r.EmployeeID || "").trim(), timecard: r.TimeCard,
      name: r.EmployeeName, role: roleKey(r.Description), rate: +r.PayRate || 0, rateType: r.RateType || "Hourly",
      reg: +r.RegularHours || 0, ot: +r.OvertimeHours || 0, prem: +r.PremiumHours || 0, total: +r.TotalHours || 0, minor: +r.Minor ? 1 : 0, brk: +r.BreakTime || 0
    }));
  }
  function normPunches(rows) {
    return rows.filter(r => r["Store Number"]).map(r => {
      const inD = isoDate(r["Punch In Date"]), outD = isoDate(r["Punch Out Date"]);
      return {
        store: digits(r["Store Number"]), date: isoDate(r["Business Date"]), empId: String(r["Employee External Reference"] || "").trim(),
        first: r["Employee First Name"], last: r["Employee Last Name"], timecard: r.TimeCard, role: roleKey(r.Department),
        inAt: inD ? inD + "T" + hhmm(r["Punch In Time"]) : "", outAt: outD ? outD + "T" + hhmm(r["Punch Out Time"]) : "",
        hours: +r.Hours || 0, adj: [r["Punch In Adjustment"], r["Punch Out Adjustment"]].filter(Boolean).join(" / "),
        group: r["Accounting Group Code"] || ""
      };
    }).filter(p => p.date);
  }

  /* ---------- HR report (one-time): seniority/hire dates and salaries, matched to punch people by name ---------- */
  // Stored as labor_hr/roster: { rows: [{ l, f, s, d, h, n, y, r }] } = last, first, store, department, hire date, seniority date, annual salary (salaried only), hourly rate (hourly only). Also rh = rehire date and co = payroll company, which no page uses yet.
  // Only C-store cards show r: BK's rates come from RTI payroll. Both show y.
  let hrIdx = {};
  const normN = v => String(v || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/-/g, " ").replace(/[^a-z\s]/g, "").replace(/\b(jr|sr|ii|iii|iv)\b/g, "").replace(/\s+/g, " ").trim();
  // Does an HR report store ("Burger King Plano-Coit", "Burger King 3714 Lakeshore") mean this store number?
  // By number when it has one, else by name with punctuation and the brand dropped, against the FindMi name and RTI's accounting code.
  const storeKey = v => String(v || "").toLowerCase().replace(/burger\s*king|subway|\bbk/g, " ").replace(/#?\d+/g, " ").replace(/[^a-z]/g, "");
  const storeKeys = {};
  function hrStoreOk(desc, num) {
    const d = String(desc || "").toLowerCase(), n = String(+digits(num) || "");
    const nums = d.match(/\d{3,6}/g) || [];
    if (n && nums.some(x => String(+x) === n)) return true;
    const dk = storeKey(d); if (dk.length < 4) return false;
    if (!storeKeys[n]) { const si = storeInfo(num); storeKeys[n] = [si.name, si.node && si.node.fullName, groupIdx[num]].map(storeKey).filter(k => k.length >= 4); }
    return storeKeys[n].some(k => k === dk || k.includes(dk) || dk.includes(k));
  }
  function hrIndex(rows) {
    const full = {}, first = {};
    (rows || []).forEach(r => {
      const f = normN(r.f), l = normN(r.l), x = Object.assign({ lt: l.split(" ").filter(Boolean) }, r);
      (full[(f + " " + l).trim()] = full[(f + " " + l).trim()] || []).push(x);
      const ft = f.split(" ")[0]; if (ft) (first[ft] = first[ft] || []).push(x);
    });
    return { full, first };
  }
  function hrMatch(I, name, store) {
    const pn = normN(name); if (!pn) return null;
    let c = I.full[pn] || [];
    if (!c.length) { const t = pn.split(" "), rest = t.slice(1); c = (I.first[t[0]] || []).filter(r => r.lt.some(x => rest.includes(x))); }
    if (c.length > 1 && store) { const here = c.filter(r => hrStoreOk(r.s, store)); if (here.length) c = here; }
    if (c.length > 1 && c.every(r => r.n === c[0].n)) c = [c[0]];
    return c.length === 1 ? c[0] : null;
  }
  /* ---------- far-away home ZIPs someone confirmed (Settings → Home ZIPs) ----------
     labor_hr/addr_ok: { ok: { punch person: { z: home ZIP, s: store, by, email, at } } }. It counts only while both the ZIP and
     the store are still the ones confirmed. Admins for some stores get it as "ZIP|store" on their stores' HR copies. */
  window.LMAddr = {
    ok(eid, z, num) {
      const a = (LM.addrOk || {})[eid], r = !a && (LM.hrByEid || {})[eid];
      return a ? a.z === z && a.s === String(num) : !!(r && r.ok && r.ok === z + "|" + num);
    },
    info: eid => (LM.addrOk || {})[eid] || null,
    // yes: { z, s } to confirm, null to undo
    async set(eid, yes) {
      if (!isAllAdmin() || SESSION._sim || !fsReady()) throw new Error("not allowed");
      const rec = yes ? { z: yes.z, s: String(yes.s), by: SESSION.name || "", email: SESSION.email || "", at: Date.now() } : null;
      await FS.setDoc(FS.doc(FS.db, "labor_hr", "addr_ok"), { ok: { [eid]: rec || FS.deleteField() }, updatedAt: Date.now() }, { merge: true });
      LM.addrOk = Object.assign({}, LM.addrOk); if (rec) LM.addrOk[eid] = rec; else delete LM.addrOk[eid];
      queueCopies();
    }
  };
  /* ---------- fuzzy HR matching: suggestions an admin confirms (typos, nicknames, married names, two-part names) ---------- */
  const NICK = [["chris", "christopher", "christian", "christina", "christine"], ["mike", "michael"], ["josh", "joshua"], ["alex", "alexis", "alexander", "alexandra", "alejandro"],
    ["matt", "matthew"], ["nick", "nicholas"], ["tony", "anthony", "antonio"], ["dan", "danny", "daniel"], ["dave", "david"], ["jim", "jimmy", "james"], ["bill", "billy", "will", "william"],
    ["bob", "rob", "robert", "bobby"], ["joe", "joey", "joseph", "jose"], ["sam", "samuel", "samantha"], ["kate", "katie", "katherine", "kathryn", "catherine"], ["liz", "beth", "elizabeth"],
    ["jen", "jenny", "jennifer"], ["jess", "jessica"], ["steve", "steven", "stephen"], ["tom", "thomas"], ["ben", "benjamin"], ["andy", "drew", "andrew"], ["greg", "gregory"],
    ["rick", "ricky", "ricardo", "richard"], ["ed", "eddie", "edward", "eduardo"], ["fer", "fernando", "fernanda"], ["lupe", "guadalupe"], ["pancho", "paco", "francisco"],
    ["vicky", "victoria"], ["abby", "abigail"], ["mandy", "amanda"], ["becky", "rebecca"], ["zach", "zachary"], ["nate", "nathan", "nathaniel"], ["jon", "john", "jonathan"]];
  const NICKOF = {}; NICK.forEach(g => g.forEach(n => { NICKOF[n] = NICKOF[n] || new Set(); g.forEach(m => NICKOF[n].add(m)); }));
  const fzTok = v => String(v || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").replace(/\b(jr|sr|ii|iii|iv)\b/g, " ").trim().split(/\s+/).filter(Boolean);
  function lev(a, b) {
    if (a === b) return 0; if (!a.length || !b.length) return a.length || b.length;
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1) - (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? 1 : 0));
      prev = cur;
    }
    return prev[b.length];
  }
  // how two name words relate: "same", "nick", "typo", "prefix" (Fernand/Fernando), or null
  function wordRel(a, b) {
    if (a === b) return "same";
    if (NICKOF[a] && NICKOF[a].has(b)) return "nick";
    const m = Math.max(a.length, b.length), d = lev(a, b);
    if (Math.min(a.length, b.length) >= 3 && d <= (m >= 7 ? 2 : 1)) return "typo";
    if (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a))) return "prefix";
    return null;
  }
  const relAny = (as, bs) => { let best = null; as.forEach(a => bs.forEach(b => { const r = wordRel(a, b); if (r && (!best || r === "same")) best = r; })); return best; };
  // best HR row for a punch name that the exact matcher missed. rows: HR rows; taken: Set of rows already matched to someone.
  // first names that often come before the name someone goes by (Maria Magdalena → Magdalena, Jose Luis → Luis)
  const GIVEN_LEAD = new Set(["maria", "ma", "jose", "juan", "juana", "ana", "luis", "jesus", "mary", "john", "james", "william", "joseph", "anna", "rosa", "jo"]);
  const cap = w => w.charAt(0).toUpperCase() + w.slice(1);
  function hrSuggest(rows, name, store, taken) {
    const t = fzTok(name); if (!t.length) return null;
    const score = r => {
      const f = fzTok(r.f), l = fzTok(r.l); if (!f.length || !l.length) return null;
      const fr = relAny(t.slice(0, Math.max(1, t.length - 1)), f), lr = relAny(t.slice(1), l);
      const joined = lev(t.join(""), f.concat(l).join("")) <= 1 || lev(t.join(""), l.concat(f).join("")) <= 1;
      if (fr && lr) return { s: (fr === "same" ? 2 : 1) + (lr === "same" ? 2 : 1), why: fr === "same" && lr === "same" ? "same name, different spacing" : `${fr === "same" ? "" : "first name " + (fr === "nick" ? "nickname" : "spelling")}${fr !== "same" && lr !== "same" ? ", " : ""}${lr === "same" ? "" : "last name " + (lr === "nick" ? "nickname" : "spelling")}` };
      if (joined) return { s: 3, why: "same letters, different spacing" };
      // swapped first/last
      if (relAny(t.slice(-1), f) === "same" && relAny(t.slice(0, 1), l) === "same") return { s: 3, why: "first and last swapped" };
      return null;
    };
    const here = rows.filter(r => !taken.has(r) && hrStoreOk(r.s, store));
    let c = here.map(r => ({ r, m: score(r) })).filter(x => x.m);
    if (!c.length) {
      // only one person at the store shares the last name (goes by a middle name: "Magdalena" for Maria Magdalena) or the first name (married or changed last name)
      const ft = t[0], lt = t.slice(1);
      const byL = here.filter(r => fzTok(r.l).some(x => lt.some(y => x === y || wordRel(x, y) === "typo")));
      const byF = here.filter(r => fzTok(r.f).some(x => wordRel(ft, x) === "same" || wordRel(ft, x) === "typo"));
      if (byL.length === 1) {
        const f = fzTok(byL[0].f), lead = GIVEN_LEAD.has(f[0]), init = f.some(x => x[0] === ft[0] && (x.startsWith(ft) || ft.startsWith(x) || lev(x, ft) <= Math.max(3, Math.floor(Math.max(x.length, ft.length) * 0.4))));
        c = [{ r: byL[0], m: lead ? { s: 2, why: `same last name, only one at this store; ${cap(f[0])} is often a first name before the one used` } : init ? { s: 2, why: "same last name and a similar first name, only one at this store" } : { s: 0, why: "same last name, only one at this store, different first name" } }];
      } else if (byF.length === 1) c = [{ r: byF[0], m: { s: 0, why: "same first name, only one at this store, different last name (married name?)" } }];
    }
    if (!c.length) c = rows.filter(r => !taken.has(r)).map(r => ({ r, m: score(r) })).filter(x => x.m && x.m.s >= 3).map(x => (x.m.why += ", at another store", x));
    if (!c.length) return null;
    c.sort((a, b) => b.m.s - a.m.s);
    if (c.length > 1 && c[1].m.s === c[0].m.s) return null;   // two equally good guesses: leave it to the admin
    return { row: c[0].r, why: c[0].m.why, strong: c[0].m.s >= 2 };
  }
  // confirmed pairs (labor_hr/links): punch person (hashed id) -> HR row key; rejected guesses are remembered so they aren't offered again
  const hrKey = r => normN(r.l) + "|" + normN(r.f) + "|" + String(r.s || "").trim().toLowerCase();
  function rebuildHr() {
    Object.keys(storeKeys).forEach(k => delete storeKeys[k]);
    hrIdx = {}; LM.hrIndex = null;
    if (!(LM.hrRows || []).length) { hrIdx = Object.assign({}, LM.hrByEid); return; }   // not an admin: rows already matched, own stores only
    const I = LM.hrIndex = hrIndex(LM.hrRows);
    Object.entries(LM.people || {}).forEach(([eid, p]) => { const m = hrMatch(I, p.name, p.store); if (m) hrIdx[eid] = m; });
    const links = (LM.hrLinks || {}).links || {}, byKey = {}; LM.hrRows.forEach(r => byKey[hrKey(r)] = r);
    Object.entries(links).forEach(([eid, k]) => { if (!hrIdx[eid] && byKey[k]) hrIdx[eid] = byKey[k]; });
  }
  const hrFor = eid => hrIdx[eid] || null;
  const yrs = iso => { const d = new Date(iso + "T12:00:00"); return isNaN(d) ? null : (Date.now() - d) / (864e5 * 365.25); };
  const longDate = iso => { const d = new Date(iso + "T12:00:00"); return isNaN(d) ? iso : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }); };
  window.LMHR = {
    loaded: () => (LM.hrRows || []).length > 0 || Object.keys(LM.hrByEid || {}).length > 0,
    find(eid, name, store) { return (eid && hrIdx[eid]) || (LM.hrIndex && name ? hrMatch(LM.hrIndex, name, store) : null); },
    years: iso => yrs(iso),
    label(iso) { const y = yrs(iso); return y == null ? "" : y >= 1 ? y.toFixed(1) + " yrs" : Math.max(0, Math.round(y * 12)) + " mo"; },
    tip(r) { return r ? `Experience counted from the seniority date, ${longDate(r.n)}${r.h && r.h !== r.n ? `. Current hire date: ${longDate(r.h)} (rehired or came over in an acquisition)` : ""}. From the HR report${r.d ? ", listed as " + r.d : ""}.` : ""; },
    tag(eid, name, store) { const r = this.find(eid, name, store); return r && r.n ? `<span class="pill na" tabindex="0" data-tip="${esc(this.tip(r))}">${esc(this.label(r.n))}</span>` : ""; }
  };

  /* ---------- derived ---------- */
  let payIdx = {}, groupIdx = {}, rateMed = {};
  const scoped = () => !!(window.SESSION_SCOPED && window.SESSION_SCOPED());
  function applyScope() {   // non-admin sessions only keep their own stores' labor
    LM._all = LM._all || {};
    ["punches", "payroll", "people", "payrollPeriods"].forEach(k => { if (LM[k] !== LM._all[k + "_view"]) LM._all[k] = LM[k]; });
    const all = LM._all;
    groupIdx = {}; (all.punches || []).forEach(p => { if (!groupIdx[p.store] && p.group) groupIdx[p.store] = p.group; });
    if (!scoped() || !window.LM_TREE_READY) { LM.punches = all.punches || []; LM.payroll = all.payroll || []; LM.people = all.people || {}; LM.payrollPeriods = all.payrollPeriods || []; }
    else {
      const ok = n => !!nodeFor(n);
      LM.punches = (all.punches || []).filter(p => ok(p.store));
      LM.payroll = (all.payroll || []).filter(r => ok(r.store));
      LM.people = Object.fromEntries(Object.entries(all.people || {}).filter(([, p]) => ok(p.store)));
      LM.payrollPeriods = (all.payrollPeriods || []).map(pp => Object.assign({}, pp, { rows: pp.rows.filter(r => ok(r.store)) }));
    }
    ["punches", "payroll", "people", "payrollPeriods"].forEach(k => all[k + "_view"] = LM[k]);
  }
  LM.rateOf = eid => (payIdx[eid] && payIdx[eid].rate) || null;   // admins, Directors and District Managers: a GM's data has no rates
  function rebuildIndexes() {
    applyScope(); rebuildHr();
    // rate + role: each person's newest payroll row. Rows without rates (a GM's) still give the role and hours.
    payIdx = {}; (LM.payrollPeriods || []).forEach(pp => pp.rows.forEach(r => payIdx[r.empId] = r));
    Object.entries(LM.people || {}).forEach(([eid, p]) => {
      const old = (LM.oldRates || {})[eid], cur = payIdx[eid]; if (cur && (cur.rate || !old)) return;
      if (old || (LM.costs && p.payRole)) payIdx[eid] = Object.assign({ name: p.name, store: p.store }, cur || {}, { empId: eid, rate: old ? old.rate : 0, role: (cur && cur.role) || (old && old.role) || p.payRole || p.role, ot: 0 });
    });
    // People with no payroll rate yet (new hires since the last payroll file) get their store's median rate for their role
    rateMed = {};
    const bag = {}; const add = (k, v) => (bag[k] = bag[k] || []).push(v);
    Object.values(payIdx).forEach(p => { if (p.rate > 0 && p.role !== "Mgmt Salary" && p.rate < 100) { add(p.role, p.rate); if (p.store) add(p.store + "|" + p.role, p.rate); } });
    Object.entries(bag).forEach(([k, v]) => { v.sort((a, b) => a - b); rateMed[k] = v[Math.floor(v.length / 2)]; });
    const byEmp = {};
    LM.punches.forEach(p => (byEmp[p.empId] = byEmp[p.empId] || []).push(p));
    Object.values(byEmp).forEach(list => {   // OT estimate: hours past the weekly threshold, in punch order
      list.sort((a, b) => (a.inAt || a.date).localeCompare(b.inAt || b.date));
      let wk = "", cum = 0;
      list.forEach(p => { const w = weekStart(p.date); if (w !== wk) { wk = w; cum = 0; } cum += p.hours; p.otEst = Math.max(0, Math.min(p.hours, cum - OT_THRESHOLD)); });
    });
    const ds = LM.punches.map(p => p.date).sort();
    LM.range = ds.length ? { from: ds[0], to: ds[ds.length - 1] } : null;
  }
  // Labor store number -> FindMi store node (exact, Settings alias, or name match — same rules as the roster)
  function nodeFor(num) {
    if (typeof resolveStore !== "function" || !window.LM_TREE_READY) return null;
    // exact store number, then a Settings alias. No name guessing: labor must never land on the wrong store.
    if (storeIndex[num]) return storeIndex[num];
    const al = ((typeof config !== "undefined" && config.storeAliases) || {})[num];
    return (al && storeIndex[digits(al)]) || null;
  }
  function dmOf(node) {
    if (!node || !tree) return null;
    let hit = null;
    const walk = n => { if (hit) return; if (n.kind === "dm" && n.stores.includes(node)) hit = n; (n.children || []).forEach(walk); };
    walk(tree.vp); walk(tree.unassigned);
    return hit;
  }
  // A store's Director: through its District Manager, or straight from FindMi when the store has no District Manager.
  function doOf(dm, node) {
    if (!tree) return null;
    if (dm) return tree.vp.children.find(d => d.children.includes(dm)) || null;
    return node ? tree.vp.children.find(d => (d.directStores || []).includes(node)) || null : null;
  }
  function storeInfo(num) {
    const node = nodeFor(num);
    if (node) { const dm = dmOf(node), dn = doOf(dm, node); return { num, node, name: node.name, dmId: dm ? dm.id : "", dmName: dm ? dm.name : "No District Manager", doName: dn ? dn.name : "" }; }
    const a = String(groupIdx[num] || "").replace(/^BK/i, "").replace(/\d+$/, "");
    return { num, node: null, name: (a ? a.charAt(0).toUpperCase() + a.slice(1).toLowerCase() + " · " : "") + "#" + num, dmId: "", dmName: window.LM_TREE_READY ? "Not in FindMi" : "District Manager unknown", doName: "" };
  }
  function buildStores() {   // LM.stores for other views, keyed by FindMi store number
    LM.stores = {};
    if (!window.LM_TREE_READY) return;
    Object.values(storeIndex).forEach(n => { const dm = dmOf(n), dn = doOf(dm, n); LM.stores[n.num] = { num: n.num, name: n.name, fullName: n.fullName, dmId: dm ? dm.id : "", dmName: dm ? dm.name : "No District Manager", doName: dn ? dn.name : "", managers: n.managers || [] }; });
    LM.findmi = window.findmi || LM.findmi;
  }
  // Pay periods: 2 weeks, Monday to Sunday, on the grid that starts Mon Dec 28 2026 (… Dec 14–27, Dec 28–Jan 10 …)
  const PAY_ANCHOR = "2026-12-28", PAY_DAYS = 14;
  const dayNum = iso => Math.round(Date.parse(iso + "T00:00:00Z") / 864e5);
  function periodOf(iso) { const k = Math.floor((dayNum(iso) - dayNum(PAY_ANCHOR)) / PAY_DAYS), f = addDays(PAY_ANCHOR, k * PAY_DAYS); return { from: f, to: addDays(f, PAY_DAYS - 1) }; }
  const payPeriod = (from = ui.from, to = ui.to) => (LM.payrollPeriods || []).find(p => p.from === from && p.to === to) || null;
  const usePayrollOT = () => !!payPeriod();

  // What a store's hours cost on a day, for people who can't see pay: the store's blended rate for that pay period,
  // or the nearest period that has one
  function blendedRate(store, day) {
    const R = (LM.costs[store] || {}).rates || {}, p = periodOf(day), k = p.from + "_" + p.to;
    if (R[k] != null) return R[k];
    let best = null; Object.keys(R).forEach(x => { const gap = Math.abs(dayNum(x.slice(0, 10)) - dayNum(p.from)); if (!best || gap < best.gap) best = { gap, v: R[x] }; });
    return best ? best.v : 0;
  }
  function compute(from = ui.from, to = ui.to) {
    const pp = payPeriod(from, to), payOT = !!pp, ppIdx = {};
    if (pp) pp.rows.forEach(r => ppIdx[r.empId] = r);
    const stores = {}, info = {};
    const S = num => stores[num] || (stores[num] = { num, info: info[num] || (info[num] = storeInfo(num)), hours: 0, hourlyHours: 0, otHours: 0, cost: 0, hcost: 0, salCost: 0, uncostedHours: 0, emps: {}, days: {}, adj: 0 });
    LM.punches.forEach(p => {
      if (p.date < from || p.date > to) return;
      const s = S(p.store);
      const pay = payIdx[p.empId];
      const role = pay ? pay.role : p.role, salaried = role === "Mgmt Salary";
      const rate = pay ? pay.rate : salaried ? 0 : (rateMed[p.store + "|" + role] || rateMed[role] || 0);
      s.hours += p.hours; if (p.adj) s.adj++;
      const e = s.emps[p.empId] || (s.emps[p.empId] = { empId: p.empId, name: niceName(p.last, p.first) || (pay ? payName(pay.name) : ""), role, rate, hours: 0, otEst: 0, shifts: 0, adj: 0, salaried, weeks: {} });
      e.hours += p.hours; e.otEst += p.otEst || 0; e.shifts++; if (p.adj) e.adj++;
      const wk = weekStart(p.date); e.weeks[wk] = (e.weeks[wk] || 0) + p.hours;
      const d = s.days[p.date] || (s.days[p.date] = {}); d[role] = (d[role] || 0) + p.hours;
      if (salaried) s.uncostedHours += p.hours; else s.hourlyHours += p.hours;
    });
    // Salaried managers: annual salary from the HR report, spread over the days shown and split across stores by hours
    const empHours = {}, nDays = Math.max(1, Math.round((new Date(to) - new Date(from)) / 864e5) + 1);
    Object.values(stores).forEach(s => Object.values(s.emps).forEach(e => { if (e.salaried) empHours[e.empId] = (empHours[e.empId] || 0) + e.hours; }));
    Object.values(stores).forEach(s => {
      s.headcount = {}; s.hc = 0;
      Object.values(s.emps).forEach(e => {
        if (!e.salaried) {
          const p = ppIdx[e.empId];
          e.ot = payOT && p ? (p.store === s.num ? p.ot : Math.min(p.ot, e.otEst)) : e.otEst;   // payroll OT for the whole period
          e.ot = Math.min(e.ot, e.hours);
          e.cost = (e.hours - e.ot) * e.rate + e.ot * e.rate * OT_MULT;
          s.otHours += e.ot; s.cost += e.cost; s.hcost += e.cost;
        } else {
          const hr = hrFor(e.empId); e.ot = 0; e.salary = hr && hr.y || 0;
          e.cost = e.salary ? e.salary * nDays / 364 * (empHours[e.empId] ? e.hours / empHours[e.empId] : 1) : 0;
          s.cost += e.cost; s.salCost += e.cost; if (!e.salary) s.salMissing = (s.salMissing || 0) + 1;
        }
        s.headcount[e.role] = (s.headcount[e.role] || 0) + 1; s.hc++;
      });
      if (LM.costs) {   // no pay rates here: cost comes from the store's blended rate, everyone included
        const exact = ((LM.costs[s.num] || {}).rates || {})[from + "_" + to];
        s.cost = exact != null ? s.hours * exact : Object.entries(s.days).reduce((a, [d, v]) => a + Object.values(v).reduce((x, y) => x + y, 0) * blendedRate(s.num, d), 0);
        s.hcost = s.hours ? s.cost * s.hourlyHours / s.hours : 0; s.salCost = 0; s.salMissing = 0;
      }
      s.otPct = pct(s.otHours, s.hourlyHours);
      s.avgRate = s.hourlyHours ? s.hcost / s.hourlyHours : 0;
    });
    const byNode = {};
    Object.values(stores).forEach(s => { if (s.info.node) byNode[s.info.node.id] = s; });
    return { list: Object.values(stores).filter(s => s.hc > 0), byNode };
  }
  // results are kept per date range, so going back to a period you've already seen is instant
  let cacheByRange = {};
  function getCache() {
    const k = ui.from + "_" + ui.to;
    if (!cacheByRange[k]) { cacheByRange[k] = LM.punches.length ? compute() : { list: [], byNode: {} }; const ks = Object.keys(cacheByRange); if (ks.length > 12) delete cacheByRange[ks[0]]; }
    return cache = cacheByRange[k];
  }
  function invalidate() { cache = null; cacheByRange = {}; }

  /* Labor summary for a hierarchy node (store, DM, DO, VP) — used on the People tree cards */
  function storesUnder(n) {
    if (!n) return [];
    if (n.kind === "store") return [n];
    let out = (n.stores || []).concat(n.directStores || []);
    (n.children || []).forEach(c => out = out.concat(storesUnder(c)));
    return out;
  }
  window.laborForNode = function (n) {
    if (!LM.punches.length || !n) return null;
    const c = getCache(); const a = { hours: 0, hourly: 0, ot: 0, cost: 0, hc: 0, stores: 0 };
    new Set(storesUnder(n)).forEach(s => { const x = c.byNode[s.id]; if (!x) return; a.stores++; a.hours += x.hours; a.hourly += x.hourlyHours; a.ot += x.otHours; a.cost += x.cost; a.hc += x.hc; });
    if (!a.stores) return null;
    a.otPct = pct(a.ot, a.hourly);
    return a;
  };
  window.laborLine = function (n) {
    const a = window.laborForNode(n); if (!a) return "";
    return `<div class="lbr" title="Labor ${esc(dayLabel(ui.from, true))} – ${esc(dayLabel(ui.to, true))}"><span>⏱ <b>${nf0.format(a.hours)}</b> hrs</span><span>OT <span class="pill ${otClass(a.otPct)}">${nf1.format(a.otPct)}%</span></span>${typeof SESSION !== "undefined" && SESSION && SESSION.role === "manager" ? "" : `<span><b>${usd0.format(a.cost)}</b></span>`}<span><b>${a.hc}</b> on clock</span></div>`;
  };
  window.openLaborStore = function (num) { ui.sel = num; ui.dm = ""; ui.q = ""; if (window.setTab) window.setTab("labor"); };

  /* ---------- storage: shared Firestore (same project as the roster) ----------
     labor_days/{store}_{YYYY-MM}  punches for one store and month; an import replaces the dates it covers
     labor_payroll/{from}_{to}     one pay period's totals and rates
                                   (admins only; the rules refuse everyone else)
     labor_pay_store/{from}_{to}_{store}, labor_hr_store/{store}, labor_cost_store/{store}
                                   what everyone who isn't an admin reads instead, one store per document: payroll hours
                                   without rates, start dates without salaries or ZIPs, and the store's blended cost per
                                   hour for each pay period (syncStoreCopies)
     labor_people/{eid}            everyone seen in punches: store, role, first/last seen, status, events (never pay)
     labor_imports/{at}            import log (dates, files, counts, who)
     labor_hr/roster               one-time HR report: names, stores, hire + seniority dates, salaried pay
     Employee IDs are stored as a one-way hash (eid), never the raw payroll reference. */
  const KEEP_MONTHS = 2, KEEP_DAYS = 49;   // loaded at start: at least this many months, and back far enough for the 6 full weeks that alerts go by. Earlier months load when the date filter reaches them
  let loadedMonths = new Set();
  async function hashId(raw) {
    raw = String(raw || "").trim(); if (!raw) return "";
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("leadmi:" + raw));
    return [...new Uint8Array(buf)].slice(0, 8).map(b => b.toString(16).padStart(2, "0")).join("");
  }
  const monthOf = iso => iso.slice(0, 7);
  const LEAVE_DAYS = 14;   // someone counts as having left only after this many days with no punches, so short files don't create false departures
  const GONE_DAYS = 28;   // flagged "check with GM" and still no punches this long after the last one: counted as left
  const HOME_DAYS = 14;    // home store = most hours over the last two weeks of saved + new punches
  function addDays(iso, n) { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function monthsBetween(from, to) { const out = []; let [y, m] = from.split("-").map(Number); const [ty, tm] = to.split("-").map(Number); while (y < ty || (y === ty && m <= tm)) { out.push(y + "-" + String(m).padStart(2, "0")); m++; if (m > 12) { m = 1; y++; } } return out; }
  const packP = p => ({ d: p.date, e: p.empId, f: p.first, l: p.last, r: p.role, i: p.inAt, o: p.outAt, h: p.hours, a: p.adj || "", tc: p.timecard || "" });
  const unpackP = (store, group, x) => ({ store, date: x.d, empId: x.e, first: x.f, last: x.l, role: x.r, inAt: x.i, outAt: x.o, hours: x.h, adj: x.a, timecard: x.tc, group });
  // tot is hours, not pay
  const packR = r => ({ store: r.store, e: r.empId, tc: r.timecard || "", n: r.name, r: r.role, rate: r.rate, reg: r.reg, ot: r.ot, prem: r.prem, tot: r.total });
  const packPay = r => Object.assign(packR(r), r.minor ? { m: 1 } : {}, r.brk ? { b: r.brk } : {});   // under-18 flag and break time: kept in labor_payroll only, no page uses them yet
  const unpackR = x => ({ store: x.store, empId: x.e, timecard: x.tc, name: x.n, role: x.r, rate: x.rate, reg: x.reg, ot: x.ot, prem: x.prem, total: x.tot });
  const fsReady = () => window.FS && FS.db && FS.getDocs;

  let dayDocs = {};   // docId -> {store, month, group, punches:[packed]}
  async function loadMonths(months) {
    const need = months.filter(m => !loadedMonths.has(m)); if (!need.length) return;
    for (let i = 0; i < need.length; i += 10) {
      // cached in this browser; only changed months are re-read (fsync.js)
      const docs = await FSync.loadWhere("labor_days", "month", need.slice(i, i + 10), loadScope);
      Object.entries(docs).forEach(([id, d]) => dayDocs[id] = Object.assign({ _id: id }, d));
    }
    need.forEach(m => loadedMonths.add(m));
    LM.punches = [];
    Object.values(dayDocs).forEach(d => (d.punches || []).forEach(x => LM.punches.push(unpackP(d.store, d.group || "", x))));
  }
  // Only the signed-in person's stores are downloaded (index.html readScope): admins get every store,
  // a GM their store, a DM or DO theirs. Nothing is read before sign-in.
  let loadScope = null, loadedKey = null;
  // For floaters.js: who also works at another store. It works them out from every store's punches when this person has them (scope null),
  // and an all-stores admin's browser saves each store's own floaters on that store's newest labor_days document ("fl").
  LM.dayScope = () => loadScope;
  LM.dayDocs = () => dayDocs;
  function scopeNow() {
    const sc = window.LeadMiReadScope ? window.LeadMiReadScope() : undefined;
    return sc === undefined ? undefined : sc === null ? null : { field: "store", values: sc };
  }
  const scopeKey = sc => sc === undefined ? "none" : sc === null ? "all" : sc.values.join(",");
  window.addEventListener("leadmi-scope", () => {
    const sc = scopeNow(); if (scopeKey(sc) === loadedKey) return;
    loadedMonths = new Set(); dayDocs = {}; LM.ready = null;
    LM.people = {}; LM.punches = []; LM.payroll = []; LM.payrollPeriods = []; LM.imports = []; LM.available = null; LM._all = null;
    loadData();
  });
  async function loadData() {
    if (!fsReady()) { window.addEventListener("firebase-ready", loadData, { once: true }); return; }
    const sc = scopeNow(); loadedKey = scopeKey(sc);
    if (sc === undefined) return;   // not signed in yet: the sign-in fires leadmi-scope
    loadScope = sc; lmWait("labor", true, "Loading people and punches…");
    // a person limited to some stores keeps no copies of other stores' data from an earlier, wider sign-in on this browser
    if (sc) {
      await Promise.all(["labor_people", "labor_days", "labor_pay_store", "labor_hr_store", "labor_cost_store", "labor_roster_store"].map(c => FSync.keepOnly(c, sc))
        .concat(FSync.keepOnly("bench", { field: "fmStore", values: sc.values })));
    }
    if (window.payReady) await payReady();
    // An admin for every store reads the company-wide documents. An admin for some stores reads those stores' pay from
    // labor_admin_store instead, and a Director or District Manager from labor_lead_store (no home ZIPs). Until an all-stores
    // admin's browser has written it, or while Settings hides salaries, they load the copies without pay, so none reaches the browser.
    const admin = typeof isAllAdmin === "function" && isAllAdmin(), some = !admin && typeof canSeePay === "function" && canSeePay();
    const none = { field: "none", values: [] };
    if (!admin) await FSync.keepOnly("labor_payroll", none);   // pay rates
    const gm = typeof CLAIMS !== "undefined" && !!CLAIMS && CLAIMS.lmRole === "manager";   // a store's login doesn't get its average pay per hour (firestore.rules)
    if (gm) await FSync.keepOnly("labor_cost_store", none);
    const payCol = typeof CLAIMS !== "undefined" && CLAIMS && CLAIMS.lmRole === "admin" ? "labor_admin_store" : "labor_lead_store";
    for (const c of ["labor_admin_store", "labor_lead_store"]) await FSync.keepOnly(c, some && c === payCol ? sc : none);
    $("labNote").textContent = "Loading labor data…";
    try {
      const rows = o => Object.entries(o).map(([id, d]) => Object.assign({ _id: id }, d));
      // Payroll periods and the HR report cover every store in one document, with pay rates and salaries, so only admins read those.
      // Everyone else reads the per-store copies without pay that an admin's browser keeps up to date (syncStoreCopies).
      const hrDoc = id => admin ? FS.getDoc(FS.doc(FS.db, "labor_hr", id)).catch(() => null) : null;
      const mine = some ? Object.values(await FSync.load(payCol, sc).catch(e => { console.warn("pay copies", e); return {}; })) : [];
      const own = mine.length > 0;
      const [peopleById, pays, imps, hr, hrl, hrCopies, costs, oldRates, addrOk] = await Promise.all([FSync.load("labor_people", sc), admin ? FSync.load("labor_payroll").then(rows) : own ? joinPay([].concat(...mine.map(d => Object.values(d.pay || {})))) : FSync.load("labor_pay_store", sc).then(o => joinPay(rows(o))), FSync.load("labor_imports").then(rows), hrDoc("roster"), hrDoc("links"),
        admin ? {} : own ? mine.map(d => ({ store: d.store, cs: d.cs, rows: d.hr })) : FSync.load("labor_hr_store", sc).catch(e => { console.warn("hr copies", e); return {}; }),
        admin || own ? null : gm ? {} : FSync.load("labor_cost_store", sc).catch(e => { console.warn("cost copies", e); return {}; }), hrDoc("old_rates"), hrDoc("addr_ok")]);
      LM.costs = costs;   // null for an admin, who works costs out from the pay rates
      LM.oldRates = oldRates && oldRates.exists() ? oldRates.data().rates || {} : Object.fromEntries([].concat(...mine.map(d => d.old || [])).map(o => [o.e, { rate: o.rate, role: o.role }]));
      LM.addrOk = addrOk && addrOk.exists() ? addrOk.data().ok || {} : {};
      LM.hrByEid = {}; Object.values(hrCopies).forEach(d => (d.rows || []).forEach(r => { if (r.e) LM.hrByEid[r.e] = r; }));
      LM.csCopies = Object.values(hrCopies).filter(d => d.cs);   // C-store people for everyone but an all-stores admin (cstore.js)
      LM.hrLinks = hrl && hrl.exists() ? Object.assign({ links: {}, rejects: {} }, hrl.data()) : { links: {}, rejects: {} };
      LM.hrRows = hr && hr.exists() ? (hr.data().rows || []) : []; LM.hrFile = hr && hr.exists() ? { at: hr.data().at, by: hr.data().by, file: hr.data().file } : null;
      LM.people = {}; Object.entries(peopleById).forEach(([id, p]) => LM.people[id] = Object.assign({ _id: id }, p));
      LM.payrollPeriods = pays.map(p => ({ id: p._id, from: p.from, to: p.to, rows: (p.rows || []).map(unpackR) })).sort((a, b) => a.from.localeCompare(b.from));
      LM.payroll = LM.payrollPeriods.length ? LM.payrollPeriods[LM.payrollPeriods.length - 1].rows : [];
      LM.imports = imps.sort((a, b) => b.at - a.at);
      const last = LM.imports.reduce((m, x) => x.to > m ? x.to : m, "");
      const first = LM.imports.reduce((m, x) => !m || x.from < m ? x.from : m, "");
      LM.available = last ? { from: first, to: last } : null;
      if (last) { const ms = monthsBetween(first, last); const back = monthOf(addDays(last, -KEEP_DAYS)); await loadMonths(ms.filter((m, i) => i >= ms.length - KEEP_MONTHS || m >= back)); }
      if (admin) await moveOldRates();
      await migrateOldTerms();
    } catch (e) { console.warn("labor load", e); LM.loadError = window.fsErrorText ? fsErrorText(e) : e.message; }
    lmWait("labor", false);
    LM.ready = "in:" + loadedKey;   // punches, people and HR for this sign-in are all in (home.js waits for this before counting people)
    afterData(true);
    if (admin && !sc && !LM.loadError) queueCopies();
  }
  // one payroll period, put back together from this person's stores: {_id, from, to, rows}
  function joinPay(docs) {
    const by = {};
    docs.forEach(d => { const k = d.from + "_" + d.to, p = by[k] = by[k] || { _id: k, from: d.from, to: d.to, rows: [] }; p.rows = p.rows.concat(d.rows || []); });
    return Object.values(by).filter(p => p.rows.length);
  }
  /* Per-store copies of the documents that cover every store, with pay taken out, so the database rules can hand each
     person only their own stores and a GM can't download what someone earns:
       labor_pay_store/{from}_{to}_{store}   payroll hours, no rates
       labor_hr_store/{store}                start dates, no salaries or home ZIPs
       labor_cost_store/{store}              rates: {"{from}_{to}": cost per hour worked, hourly and salaried together}
     One more copy keeps the pay, and only that store's admins can read it:
       labor_admin_store/{store}             pay: {"{from}_{to}": {from, to, rows}}, hr: with salaries and home ZIPs, old: rates from before payroll files;
                                           a C-store: hr with salaries and hourly rates, cs: true
     And one more for its Director and District Manager:
       labor_lead_store/{store}              the same without home ZIPs, or the pay of anyone the HR report lists above store level
     Runs when an admin loads. labor_hr/store_copies remembers what was written, so nothing is written twice.
     The rules refuse copies without v: COPY_V, so a tab still running an older version can't put pay back. */
  const COPY_V = 2;
  const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 ^ s.charCodeAt(i)) >>> 0; return h.toString(36) + "." + s.length; };
  let copying = Promise.resolve();
  function queueCopies() { copying = copying.then(syncStoreCopies).catch(e => console.warn("store copies", e)); return copying; }
  // {"{from}_{to}": {store: cost per hour}} for every pay period and payroll file whose punches are all loaded here
  function blendedRates() {
    const av = LM.available, out = {}; if (!av) return out;
    payPeriods().concat(LM.payrollPeriods || []).forEach(p => {
      const from = p.from < av.from ? av.from : p.from, to = p.to > av.to ? av.to : p.to;
      if (from > to || monthsBetween(from, to).some(m => !loadedMonths.has(m))) return;
      const o = {}; compute(p.from, p.to).list.forEach(s => { if (s.hours > 0 && s.cost > 0) o[s.num] = Math.round(s.cost / s.hours * 1e4) / 1e4; });
      if (Object.keys(o).length) out[p.from + "_" + p.to] = o;
    });
    return out;
  }
  // A row of the admins' copy as a Director or District Manager gets it: no home ZIP, and no pay for someone above store level.
  function leadRow(r) {
    const { z, ok, ...x } = r, hr = r.e && hrIdx[r.e];
    if (/above store|district|area coach|director/i.test((hr && hr.d) || r.d || "")) ["rate", "y", "r"].forEach(k => { if (typeof x[k] === "number") x[k] = 0; });
    return x;
  }
  async function syncStoreCopies() {
    if (!(typeof isAllAdmin === "function" && isAllAdmin()) || LM.costs) return;
    const ref = FS.doc(FS.db, "labor_hr", "store_copies"), snap = await FS.getDoc(ref);
    let was = snap.exists() ? snap.data() : {}; const again = was.v !== COPY_V;   // copies from before pay was taken out: write them all again
    const next = { v: COPY_V, pay: Object.assign({}, was.pay), hr: was.hr || {}, cost: Object.assign({}, was.cost), adm: Object.assign({}, was.adm), lead: Object.assign({}, was.lead), roster: was.roster || "" }, ops = [], now = Date.now();
    const byStore = (rows, key) => { const o = {}; rows.forEach(r => { const s = String(key(r) || ""); if (s && !s.includes("/")) (o[s] = o[s] || []).push(r); }); return o; };
    const copy = (old, groups, sig, col, id, extra) => {
      if (old && old.sig === sig && !again) return old;
      const stores = Object.keys(groups).sort();
      // a store that dropped out of a re-imported file gets an empty copy
      new Set(stores.concat((old && old.stores) || [])).forEach(s => ops.push([col, id(s), Object.assign({ v: COPY_V, store: s, rows: groups[s] || [], updatedAt: now }, extra)]));
      return { sig, stores };
    };
    (LM.payrollPeriods || []).forEach(p => {
      const k = p.from + "_" + p.to, groups = byStore(p.rows.map(r => ({ store: r.store, e: r.empId, n: r.name, r: r.role, reg: r.reg, ot: r.ot })), r => r.store);
      next.pay[k] = copy(next.pay[k], groups, hash(JSON.stringify(groups)), "labor_pay_store", s => k + "_" + s, { from: p.from, to: p.to });
    });
    if ((LM.hrRows || []).length) {
      const rows = Object.keys(hrIdx).sort().map(eid => { const r = hrIdx[eid]; return { e: eid, l: r.l, f: r.f, d: r.d || "", h: r.h || "", n: r.n || "" }; });
      const groups = byStore(rows, r => (LM.people[r.e] || {}).store);
      next.hr = copy(next.hr, groups, hash(JSON.stringify(groups)), "labor_hr_store", s => s, {});
    }
    // C-store people have no punches, so they go by the store the HR report names: name, job and dates only, no pay or home ZIPs
    if ((LM.hrRows || []).length && window.LMCStore && LMCStore.known()) {
      const groups = LMCStore.copies(LM.hrRows);
      next.cs = copy(was.cs, groups, hash(JSON.stringify(groups)), "labor_hr_store", s => s, { cs: true });
    } else if (was.cs) next.cs = was.cs;
    const cost = {};
    Object.entries(blendedRates()).forEach(([k, o]) => { const sig = hash(JSON.stringify(o)); if (next.cost[k] === sig) return; next.cost[k] = sig; Object.entries(o).forEach(([s, v]) => (cost[s] = cost[s] || {})[k] = v); });
    Object.entries(cost).forEach(([s, rates]) => ops.push(["labor_cost_store", s, { v: COPY_V, store: s, rates, updatedAt: now }]));
    // the admins' copy, and the one for Directors and District Managers: one document per store, holding only what changed
    const adm = {}, lead = {}, storeOf = eid => (LM.people[eid] || {}).store, eids = Object.keys(LM.people || {}).sort();
    const changed = (done, out, key, groups, put, empty) => {
      const sig = hash(JSON.stringify(groups)), old = done[key], stores = Object.keys(groups).sort(); if (old && old.sig === sig) return;
      new Set(stores.concat((old && old.stores) || [])).forEach(s => put(out[s] = out[s] || {}, groups[s] || empty));
      done[key] = { sig, stores };
    };
    const forAdmins = (key, groups, put, empty) => {
      changed(next.adm, adm, key, groups, put, empty);
      changed(next.lead, lead, key, Object.fromEntries(Object.entries(groups).map(([s, rows]) => [s, rows.map(leadRow)])), put, empty);
    };
    (LM.payrollPeriods || []).forEach(p => { const k = p.from + "_" + p.to; forAdmins(k, byStore(p.rows.map(packR), r => r.store), (d, rows) => { (d.pay = d.pay || {})[k] = { from: p.from, to: p.to, rows }; }, []); });
    if ((LM.hrRows || []).length) forAdmins("hr", byStore(eids.filter(e => hrIdx[e]).map(e => { const r = hrIdx[e]; return { e, l: r.l, f: r.f, d: r.d || "", h: r.h || "", n: r.n || "", y: r.y || 0, z: r.z || "", ...(LM.addrOk[e] ? { ok: LM.addrOk[e].z + "|" + LM.addrOk[e].s } : {}) }; }), r => storeOf(r.e)), (d, rows) => { d.hr = rows; }, []);
    if ((LM.hrRows || []).length && window.LMCStore && LMCStore.known()) forAdmins("cs", LMCStore.copies(LM.hrRows, true), (d, rows) => { d.hr = rows; d.cs = true; }, []);
    forAdmins("old", byStore(eids.filter(e => LM.oldRates[e]).map(e => ({ e, rate: LM.oldRates[e].rate || 0, role: LM.oldRates[e].role || "" })), r => storeOf(r.e)), (d, list) => { d.old = list; }, []);
    Object.entries(adm).forEach(([s, d]) => ops.push(["labor_admin_store", s, Object.assign(d, { store: s, updatedAt: now })]));
    Object.entries(lead).forEach(([s, d]) => ops.push(["labor_lead_store", s, Object.assign(d, { v: COPY_V, store: s, updatedAt: now })]));
    if (!ops.length) return;
    // the note of what was written goes last, so an interrupted run starts over next time
    ops.push(["labor_hr", "store_copies", Object.assign(next, { updatedAt: now })]);
    for (let i = 0; i < ops.length; i += 200) {
      const b = FS.writeBatch(FS.db); ops.slice(i, i + 200).forEach(([c, id, d]) => b.set(FS.doc(FS.db, c, id), d, ["labor_cost_store", "labor_admin_store", "labor_lead_store"].includes(c) ? { merge: true } : {})); await b.commit();
    }
    console.info("LeadMi: updated " + (ops.length - 1) + " per-store copies");
  }
  // Pay rates used to sit on labor_people, which a store's GM, DM and DO read. Move them to labor_hr (admins only).
  async function moveOldRates() {
    const has = Object.entries(LM.people || {}).filter(([, p]) => "rate" in p); if (!has.length) return;
    const now = Date.now();
    has.forEach(([eid, p]) => { if (p.rate) LM.oldRates[eid] = { rate: p.rate, role: p.payRole || p.role || "" }; });
    await FS.setDoc(FS.doc(FS.db, "labor_hr", "old_rates"), { rates: LM.oldRates, updatedAt: now });
    for (let i = 0; i < has.length; i += 400) {
      const b = FS.writeBatch(FS.db); has.slice(i, i + 400).forEach(([eid]) => b.set(FS.doc(FS.db, "labor_people", eid), { rate: FS.deleteField(), updatedAt: now }, { merge: true })); await b.commit();
    }
    has.forEach(([, p]) => { delete p.rate; });
    console.info("LeadMi: moved " + has.length + " pay rates out of the store records");
  }
  // One-time repairs, run when an admin loads (each is a no-op once fixed):
  //  - imports before the check-with-GM change marked people "left" after 2 weeks with no punches: they become "check with GM"
  //  - an older punch file imported before history-only imports existed added false hires/rehires and reactivated past staff
  async function migrateOldTerms() {
    if (!(typeof isAllAdmin === "function" && isAllAdmin()) || !fsReady()) return;
    const base = (LM.imports || []).filter(i => i.baseline).reduce((m, i) => !m || i.from < m ? i.from : m, "");
    const now = Date.now(), fixes = [];
    Object.entries(LM.people || {}).forEach(([eid, p]) => {
      let ev = (p.events || []).slice(), status = p.status, changed = false;
      if (base) { const keep = ev.filter(e => !((e.t === "hire" || e.t === "rehire") && e.d < base)); if (keep.length !== ev.length) { ev = keep; changed = true; } }
      const last = ev[ev.length - 1];
      if (last && last.t === "term" && !last.auto && !last.by && status !== "check") { ev[ev.length - 1] = Object.assign({}, last, { t: "check" }); status = "check"; changed = true; }
      else if (base && (!status || status === "active") && p.lastSeen && p.lastSeen < base && !(last && last.t === "leave")) { status = "inactive"; changed = true; }   // only seen in older history: past staff
      if (!changed) return;
      const upd = { status, events: ev, updatedAt: now }; if (status === "check" && p.status !== "check") upd.checkSince = (last && last.d) || p.lastSeen || "";
      Object.assign(p, upd); fixes.push([eid, upd]);
    });
    for (let i = 0; i < fixes.length; i += 400) {
      const b = FS.writeBatch(FS.db); fixes.slice(i, i + 400).forEach(([eid, upd]) => b.set(FS.doc(FS.db, "labor_people", eid), upd, { merge: true }));
      try { await b.commit(); } catch (e) { console.warn("repair people", e); return; }
    }
    if (fixes.length) console.info("LeadMi: repaired " + fixes.length + " roster entries");
  }
  function afterData(resetRange) {
    rebuildIndexes(); invalidate();
    const av = LM.available;
    if (av && (resetRange || !ui.from || ui.from < av.from || ui.to > av.to)) {   // default view: the latest import
      const pp = periodOf(av.to); ui.from = pp.from; ui.to = pp.to;   // default view: the pay period with the newest punches
    }
    renderLabor(); fire(); weeklyPrompt();
  }

  // Upload reminders (banner + Settings → Uploads) live in uploads.js
  function weeklyPrompt() { if (window.LMUploads) window.LMUploads.refresh(); }
  function fire() { window.dispatchEvent(new CustomEvent("leadmi-data")); }   // each tab re-renders itself if it's the one showing
  async function ensureRange() { if (!LM.available || !fsReady()) return; const ms = monthsBetween(ui.from < LM.available.from ? LM.available.from : ui.from, ui.to); if (ms.some(m => !loadedMonths.has(m))) { $("labNote").textContent = "Loading…"; await loadMonths(ms); rebuildIndexes(); invalidate(); queueCopies(); } }

  /* ---------- import: preview the change, then apply (like FindMi's batch import) ---------- */
  let pending = {}, plan = null;
  window.openLaborImport = function () {
    if (typeof isAllAdmin === "function" && !isAllAdmin()) { toast("Only admins for all stores can import labor files"); return; }
    pending = {}; plan = null; LMUploads.clear(); IL.lines = []; logRender(); $("labImpList").innerHTML = ""; hrWide(); $("labImpErr").textContent = ""; $("labImpApply").disabled = true; $("labImpInput").value = ""; $("labImpModal").classList.add("active");
  };
  const serialDay = v => {   // Excel serial number or M/D/YYYY text -> YYYY-MM-DD ("00/00/0000" -> "")
    if (typeof v === "number" && v > 0) return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5).toISOString().slice(0, 10);
    if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
    const m = String(v || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (!m || +m[3] < 1900) return "";
    return m[3] + "-" + m[1].padStart(2, "0") + "-" + m[2].padStart(2, "0");
  };
  /* ---------- import log: every step, warning and error in plain words, copyable for support ---------- */
  const IL = { lines: [], t0: 0 };
  function logReset() { IL.lines = []; IL.t0 = Date.now(); logRender(); }
  function log(level, msg, detail) { IL.lines.push({ level, msg, detail: detail || "", at: Date.now() }); logRender(); }
  function logText() { return [`LeadMi import log · ${new Date(IL.t0 || Date.now()).toLocaleString()} · ${navigator.userAgent}`].concat(IL.lines.map(l => `[+${((l.at - IL.t0) / 1000).toFixed(1)}s] ${l.level.toUpperCase()} ${l.msg}${l.detail ? "\n    " + String(l.detail).replace(/\n/g, "\n    ") : ""}`)).join("\n"); }
  function logRender() {
    const box = $("labImpLog"); if (!box) return;
    if (!IL.lines.length) { box.innerHTML = ""; return; }
    const bad = IL.lines.filter(l => l.level === "error").length, warn = IL.lines.filter(l => l.level === "warn").length;
    const icon = { ok: "✓", info: "·", warn: "⚠", error: "✕" };
    box.innerHTML = `<details ${bad ? "open" : ""} class="implog"><summary>Import log · ${IL.lines.length} steps${warn ? ` · <span style="color:var(--warn,#b45309)">${warn} warning${warn === 1 ? "" : "s"}</span>` : ""}${bad ? ` · <span style="color:var(--bad,#b91c1c)">${bad} error${bad === 1 ? "" : "s"}</span>` : ""}</summary>
      <div class="implog-body">${IL.lines.map(l => `<div class="il ${l.level}"><span class="ic">${icon[l.level] || "·"}</span><div><div>${esc(l.msg)}</div>${l.detail ? `<div class="dt">${esc(l.detail)}</div>` : ""}</div></div>`).join("")}</div>
      <button class="btn xs" type="button" id="labImpLogCopy">Copy details</button></details>`;
    const c = $("labImpLogCopy"); if (c) c.onclick = () => { const t = logText(); (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast("Import log copied")).catch(() => { const ta = document.createElement("textarea"); ta.value = t; document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove(); toast("Import log copied"); }); };
  }
  // What a Firestore error means, and what to do about it
  function explainFs(e, ctx) {
    const code = String((e && e.code) || "").replace(/^firestore\//, ""), raw = String((e && e.message) || e || "");
    const why = {
      "invalid-argument": /payload size|request.*too large|exceeds/i.test(raw) ? "The save was too big for one request (the database takes at most about 10 MB at a time)." : /longer than 1048487 bytes|exceeds the maximum allowed size/i.test(raw) ? "One record is over the database's 1 MB limit per record." : /undefined/i.test(raw) ? "A value in the file was empty where the database needs one." : "The database rejected the data as invalid.",
      "permission-denied": "The database rules don't allow this write. See README → Database rules.",
      "resource-exhausted": "Firebase's daily free quota is used up. It resets at midnight Pacific; try again after that, or upgrade the Firebase plan.",
      "unavailable": "Couldn't reach the database (network or Firebase outage). Check the connection and try again.",
      "deadline-exceeded": "The database took too long to answer. Try again; a smaller file also helps.",
      "unauthenticated": "You're not signed in to the database. Sign out and back in.",
      "failed-precondition": "The database needs an index or setting for this. Send the copied log to IT."
    }[code] || "Unexpected error.";
    return { short: `${ctx}: ${why}`, detail: `code: ${code || "none"}\nmessage: ${raw}` };
  }
  const clean = v => JSON.parse(JSON.stringify(v, (k, x) => x === undefined ? null : (typeof x === "number" && !isFinite(x) ? 0 : x)));   // no undefined/NaN in saved docs
  const sizeOf = d => new Blob([JSON.stringify(d)]).size;

  async function readHrReport(f) {
    if (!(await lmLib("XLSX"))) throw new Error("the spreadsheet reader didn't load");
    const wb = XLSX.read(await f.arrayBuffer(), { type: "array" });
    const grid = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: "" });
    const head = (grid[0] || []).map(h => String(h).trim()), col = k => head.indexOf(k);
    if (!isHrReport(head)) return null;
    const out = [];
    grid.slice(1).forEach(r => {
      const g = k => col(k) < 0 ? "" : r[col(k)];
      const l = String(g("Legal_Lastname")).trim(), f = String(g("Legal_Firstname")).trim(); if (!l && !f) return;
      const h = serialDay(g("Hire_Date")), n = serialDay(g("Seniority_Date")) || serialDay(g("Acq.SeniorityDate")) || h;
      const salaried = /salar/i.test(String(g("Pay_Type"))), y = salaried ? +String(g("Annual_Salary")).replace(/[^0-9.]/g, "") || 0 : 0;
      const z = (String(g("Zipcode")).match(/\d+/) || [""])[0], zip = z && z.length <= 5 ? z.padStart(5, "0") : z.slice(0, 5);   // 5-digit ZIP only (Excel drops leading zeros)
      const x = { l, f, s: String(g("Store_Desc")).trim(), d: String(g("Department_Desc")).trim(), h, n }; if (y) x.y = y; if (/^\d{5}$/.test(zip) && zip !== "00000") x.z = zip;
      // C-stores have no RTI payroll, so this is the only source of their hourly rates. BK's are kept but not used: RTI payroll is their source.
      const rh = serialDay(g("Rehire_Date")), co = String(g("Payroll_Profile_Desc")).trim(); if (rh) x.rh = rh; if (co) x.co = co;
      const rate = salaried ? 0 : +String(g("Rate_1")).replace(/[^0-9.]/g, "") || 0; if (rate) x.r = rate;
      out.push(x);
    });
    return out;
  }
  async function takeFiles(files) {
    files = await LMUploads.sort(files, "labor", !!Object.keys(pending).length);
    if (!files.length) return;   // they belong to the sales import, which opens with them now or after this one
    $("labImpErr").textContent = ""; logReset();
    for (const f of files) {
      try {
        log("info", `Reading ${f.name}`, `${(f.size / 1048576).toFixed(1)} MB`);
        if (/\.xlsx?$/i.test(f.name)) {
          const rows = await readHrReport(f);
          if (!rows) { $("labImpErr").textContent += `${f.name}: LeadMi doesn't know these columns. ${LMUploads.KNOWN} `; log("error", `${f.name}: couldn't tell what this file is`, "The HR report needs columns Legal_Lastname, Legal_Firstname, Hire_Date, Seniority_Date."); continue; }
          const noDate = rows.filter(r => !r.n).length;
          log("ok", `HR report: ${rows.length} people`, noDate ? `${noDate} rows have no hire or seniority date` : "");
          pending.hr = { name: f.name, rows }; continue;
        }
        const rows = parseCSV(await f.text()); const kind = detectKind(rows);
        if (!kind) { $("labImpErr").textContent += `${f.name}: LeadMi doesn't know these columns. ${LMUploads.KNOWN} `; log("error", `${f.name}: couldn't tell what this file is`, "Columns found: " + Object.keys(rows[0] || {}).join(", ") + "\nTimePunches needs: Business Date, Punch In Time. Payroll needs: PayRate, RegularHours."); continue; }
        const norm = kind === "payroll" ? normPayroll(rows) : normPunches(rows);
        const dropped = rows.length - norm.length, noId = norm.filter(r => !r.empId).length;
        log("ok", `${f.name}: ${kind === "payroll" ? "Payroll" : "Time punches"} · ${norm.length.toLocaleString()} rows`, [dropped ? `${dropped} rows skipped (no store number${kind === "punches" ? " or business date" : ""})` : "", noId ? `${noId} rows have no employee ID` : ""].filter(Boolean).join("\n"));
        if (dropped) log("warn", `${dropped} rows in ${f.name} were skipped`, kind === "punches" ? "Rows need a Store Number and a Business Date (M/D/YYYY)." : "Rows need a Store.");
        if (noId) log("warn", `${noId} rows in ${f.name} have no employee ID`, "They can't be matched to a person; their hours still count for the store.");
        const ids = {}; for (const r of norm) { if (!(r.empId in ids)) ids[r.empId] = await hashId(r.empId); r.empId = ids[r.empId]; }
        pending[kind] = { name: f.name, rows: norm };
      } catch (e) { $("labImpErr").textContent += `${f.name}: ${e.message}. `; log("error", `Couldn't read ${f.name}`, String(e && e.stack || e)); }
    }
    try { await buildPlan(); if (plan) log("ok", "Preview ready. Nothing is saved until you press Apply."); }
    catch (e) { console.warn("plan", e); const x = explainFs(e, "Reading what's already saved"); $("labImpErr").textContent = x.short; log("error", x.short, x.detail); $("labImpApply").disabled = true; }
  }
  async function buildPlan() {
    const P = pending.punches, R = pending.payroll, HR = pending.hr;
    let h = "";
    plan = null;
    if (!P && !R && !HR) { $("labImpList").innerHTML = ""; $("labImpApply").disabled = true; return; }
    if (!P && !R) { plan = { hrOnly: true }; $("labImpList").innerHTML = hrPreview(HR); $("labImpApply").disabled = false; hrWide(); return; }
    if (R && !P && !(LM.imports || []).length) { $("labImpList").innerHTML = `<div class="err">Import the matching TimePunches.csv with the first payroll file.</div>`; $("labImpApply").disabled = true; return; }
    const ds = P ? P.rows.map(x => x.date).sort() : [];
    const from = P ? ds[0] : (LM.imports[0] || {}).from, to = P ? ds[ds.length - 1] : (LM.imports[0] || {}).to;
    plan = { from, to, payFrom: from, payTo: to, hires: [], terms: [], checks: [], transfers: [], rehires: [], baseline: !Object.keys(LM.people || {}).length };
    if (P) {
      await loadMonths(monthsBetween(from, to));
      const replaced = LM.punches.filter(p => p.date >= from && p.date <= to).length;
      const seen = {};
      P.rows.forEach(p => { const s = seen[p.empId] || (seen[p.empId] = { first: p.date, last: p.date, store: p.store, role: p.role, name: niceName(p.last, p.first), hours: {} }); if (p.date < s.first) s.first = p.date; if (p.date >= s.last) { s.last = p.date; s.store = p.store; s.role = p.role; } s.hours[p.store] = (s.hours[p.store] || 0) + p.hours; });
      // home store = most hours over the last HOME_DAYS days (saved punches before this file + this file), so a short file doesn't flip it
      const winFrom = addDays(to, -(HOME_DAYS - 1));
      if (winFrom < from) { await loadMonths(monthsBetween(winFrom, from)); LM.punches.forEach(p => { const s = seen[p.empId]; if (s && p.date >= winFrom && p.date < from) s.hours[p.store] = (s.hours[p.store] || 0) + p.hours; }); }
      Object.values(seen).forEach(s => { s.store = Object.entries(s.hours).sort((a, b) => b[1] - a[1])[0][0]; });
      const newest = !LM.available || to >= LM.available.to;
      plan.history = []; plan.unhire = [];
      Object.entries(seen).forEach(([eid, s]) => {
        const old = (LM.people || {})[eid];
        if (!newest) {   // an older file only fills in history: no hires, departures or transfers
          if (!old) plan.history.push({ eid, ...s });
          else if ((old.events || []).some(e => e.t === "hire" && e.d > s.first)) plan.unhire.push({ eid, ...s });   // they were already here; not a new hire after all
          return;
        }
        if (!old) {
          // a file that also reaches back before the saved data: people who first punched before then aren't new hires
          if (!plan.baseline && LM.available && s.first < LM.available.from) plan.history.push({ eid, ...s, past: s.last < addDays(to, -LEAVE_DAYS) });
          else if (!plan.baseline) plan.hires.push({ eid, ...s });
        }
        else if (old.status === "inactive") plan.rehires.push({ eid, ...s, was: old });
        else if (old.store !== s.store) plan.transfers.push({ eid, ...s, was: old });
      });
      if (newest && !plan.baseline) {
        const inPay = new Set(R ? R.rows.map(r => r.empId) : []), leaveBefore = addDays(to, -LEAVE_DAYS); plan.leaveBefore = leaveBefore;
        const goneBefore = addDays(to, -GONE_DAYS);
        Object.values(LM.people).forEach(p => {
          if (seen[p._id] || inPay.has(p._id) || !(p.lastSeen < leaveBefore)) return;
          if (!p.status || p.status === "active") plan.checks.push(p);                     // first time: ask the GM, don't assume they left
          else if (p.status === "check" && p.lastSeen < goneBefore) plan.terms.push(p);    // still nothing well after the check: drop them
        });
      }
      plan.seen = seen; plan.replaced = replaced; plan.newest = newest;
      h += `<div class="imp-file"><span class="k">Time punches</span><span>${esc(P.name)} · ${nf0.format(P.rows.length)} punches · ${new Set(P.rows.map(x => x.store)).size} stores · <b>${dayLabel(from, true)} – ${dayLabel(to, true)}</b>${replaced ? ` · replaces ${nf0.format(replaced)} punches already saved for these dates` : ""}</span></div>`;
    }
    if (R) {
      const lastPay = (LM.payrollPeriods || []).slice(-1)[0];
      if (!P && lastPay) { plan.payFrom = lastPay.to > from ? lastPay.from : from; plan.payTo = to; }
      h += `<div class="imp-file"><span class="k">Payroll</span><span>${esc(R.name)} · ${nf0.format(R.rows.length)} employees · ${h1(R.rows.reduce((a, x) => a + x.total, 0))} hrs · pay period <input type="date" id="labPayFrom" value="${plan.payFrom}"> – <input type="date" id="labPayTo" value="${plan.payTo}"></span></div>`;
    }
    if (P) {
      const nm = x => `<b>${esc(x.name)}</b> · ${esc(storeInfo(x.store).name)}`;
      const list = (title, arr, fmt) => arr.length ? `<details style="margin-top:6px;"><summary><b>${arr.length}</b> ${title}</summary><div style="max-height:180px;overflow:auto;font-size:.76rem;padding:4px 0 0 14px;">${arr.slice().sort((a, b) => String(a.name).localeCompare(b.name)).map(fmt).join("<br>")}</div></details>` : `<div style="margin-top:6px;" class="muted">0 ${title}</div>`;
      h += `<div class="sect">Roster changes</div>`;
      if (plan.baseline) h += `<div class="muted" style="font-size:.78rem;">First load: ${nf0.format(Object.keys(plan.seen).length)} people become the starting roster. From the next import on, new hires, people who stopped punching and transfers are tracked.</div>`;
      else {
        h += list("new hires (first time in the punch data)", plan.hires, x => `${nm(x)} · first punch ${dayLabel(x.first, true)}`);
        h += list("rehires (back after being inactive)", plan.rehires, x => `${nm(x)} · back ${dayLabel(x.first, true)}`);
        h += list("transfers (home store changed)", plan.transfers, x => `<b>${esc(x.name)}</b> · ${esc(storeInfo(x.was.store).name)} → ${esc(storeInfo(x.store).name)}`);
        h += list(`no punches in 2 weeks: check with the GM (not marked as left)`, plan.checks, x => `${nm(x)} · last punch ${dayLabel(x.lastSeen, true)}`);
        h += list(`left (still no punches ${GONE_DAYS / 7} weeks after their last one, following the GM check)`, plan.terms, x => `${nm(x)} · last punch ${dayLabel(x.lastSeen, true)}`);
        if (plan.newest && plan.history.length) h += `<div class="muted" style="font-size:.76rem;margin-top:6px;">This file reaches back before the data already saved. ${plan.history.length} people first punched before then, so they aren't counted as new hires${plan.history.some(x => x.past) ? `; ${plan.history.filter(x => x.past).length} of them stopped punching more than 2 weeks before the end of the file and are saved as past staff` : ""}.</div>`;
        if (!plan.newest) h += `<div class="muted" style="font-size:.76rem;margin-top:6px;">This file is older than data already saved, so it only fills in history: no hires, departures or transfers.${plan.history.length ? ` ${plan.history.length} people only appear in this older file; they're saved as past staff, not added to today's roster.` : ""}${plan.unhire.length ? ` ${plan.unhire.length} people marked as new hires earlier already show up here, so that "new hire" is removed.` : ""}</div>`;
      }
    }
    if (HR) h += hrPreview(HR);
    $("labImpList").innerHTML = h; hrWide();
    $("labImpApply").disabled = false;
  }
  // exact name matches, confirmed links, then fuzzy guesses for the rest (an admin ticks the right ones; unticked guesses are remembered as "not them")
  function hrPlan(rows) {
    Object.keys(storeKeys).forEach(k => delete storeKeys[k]);
    const I = hrIndex(rows), act = Object.entries((LM._all && LM._all.people) || LM.people || {}).filter(([, p]) => p.status !== "inactive");
    const L = LM.hrLinks || { links: {}, rejects: {} }, byKey = {}; rows.forEach(r => byKey[hrKey(r)] = r);
    const taken = new Set(), hit = [], rest = [];
    act.forEach(([eid, p]) => { const m = hrMatch(I, p.name, p.store) || byKey[L.links[eid]]; if (m) { taken.add(m); hit.push(eid); } else rest.push([eid, p]); });
    const sugg = [], miss = [];
    rest.forEach(([eid, p]) => {
      const no = new Set((L.rejects || {})[eid] || []);
      const g = hrSuggest(rows.filter(r => !no.has(hrKey(r))), p.name, p.store, taken);
      if (g) { taken.add(g.row); sugg.push({ eid, p, row: g.row, key: hrKey(g.row), why: g.why, strong: g.strong }); } else miss.push(p);
    });
    return { act, hit, sugg, miss };
  }
  // the import window goes full screen when there are name matches to review, so as many as possible fit in one screenshot
  // [[DM name, items sorted by store then name], …] sorted by DM
  function groupByDm(items, storeOf) {
    const g = new Map();
    items.forEach(x => { const d = storeInfo(storeOf(x)).dmName || "No District Manager"; if (!g.has(d)) g.set(d, []); g.get(d).push(x); });
    return [...g.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([d, xs]) => [d, xs.sort((a, b) => String(storeInfo(storeOf(a)).name).localeCompare(storeInfo(storeOf(b)).name) || (b.strong - a.strong) || String(a.p.name).localeCompare(b.p.name))]);
  }
  function hrWide() { const m = document.querySelector("#labImpModal .modal"); if (m) m.classList.toggle("full", !!document.querySelector("#labImpList details[open] .hr-link")); }
  function hrPreview(HR) {
    const sal = HR.rows.filter(r => r.y).length, { act, hit, sugg, miss } = hrPlan(HR.rows);
    const sg = sugg.sort((a, b) => (b.strong - a.strong) || String(a.p.name).localeCompare(b.p.name));
    const hrName = r => cleanName(r.f + " " + r.l);
    return `<div class="imp-file"><span class="k">HR report</span><span>${esc(HR.name)} · ${nf0.format(HR.rows.length)} people · seniority and hire dates · ${nf0.format(sal)} annual salaries for salaried staff · ${nf0.format(HR.rows.filter(r => r.z).length)} home ZIP codes · hourly rates for ${nf0.format(HR.rows.filter(r => r.r).length)} people · rehire dates and payroll companies. Pay and ZIPs are for admins only. Burger King cards and labor cost still use the hourly rates from RTI payroll.${LM.hrFile ? " Replaces the HR report saved earlier." : ""}</span></div>
      <div style="margin-top:6px;font-size:.8rem;">Matched by name to <b>${nf0.format(hit.length)}</b> of ${nf0.format(act.length)} people in the punch roster.</div>
      ${sg.length ? `<details style="margin-top:6px;"><summary><b>${sg.length}</b> possible matches, not applied: names spelled differently in RTI and the HR report. Only exact matches are saved unless you open this and tick the ones that are the same person.</summary>
        <div style="margin-top:6px;font-size:.76rem;">Grouped by District Manager. Each line: <b>RTI name</b> ↔ <b>HR report name</b> · store, with the reason underneath. ${sg.some(x => x.strong) ? `<button type="button" class="btn xs" data-hrtick="strong">Tick the ${sg.filter(x => x.strong).length} close spellings</button> ` : ""}<button type="button" class="btn xs" data-hrtick="none">Untick all</button></div>
        <div class="hrdm" style="margin-top:6px;">${groupByDm(sg, x => x.p.store).map(([d, xs]) => `<section><h4>${esc(d)} <span>${xs.length} ${xs.length === 1 ? "person" : "people"} · ${new Set(xs.map(x => x.p.store)).size} ${new Set(xs.map(x => x.p.store)).size === 1 ? "store" : "stores"}</span></h4><div class="hrgrid one">${xs.map(x => `<label class="r" title="${esc(x.p.name + " ↔ " + hrName(x.row) + " · " + storeInfo(x.p.store).name + " · " + x.why)}"><input type="checkbox" class="hr-link" data-eid="${esc(x.eid)}" data-key="${esc(x.key)}" data-strong="${x.strong ? 1 : 0}">
          <b>${esc(x.p.name)}</b><span class="muted">↔</span><b>${esc(hrName(x.row))}</b><span>${esc(storeInfo(x.p.store).name)}</span><span class="why">${esc(x.why)}${x.row.d ? " · " + esc(x.row.d) : ""}</span></label>`).join("")}</div></section>`).join("")}</div>
        <div class="muted" style="font-size:.72rem;margin-top:4px;">Nothing here is ticked for you. Ticked pairs are saved as the same person. Unticked ones are left alone: they get no start date and will be suggested again next time. After saving, <b>Settings → Name spelling</b> lists them to fix.</div></details>` : ""}
      ${miss.length ? `<details style="margin-top:6px;"><summary><b>${miss.length}</b> ${miss.length === 1 ? "person" : "people"} in the punches with no match in the HR report (no start date)</summary><div style="max-height:180px;overflow:auto;font-size:.76rem;padding:4px 0 0 14px;">${miss.sort((a, b) => String(a.name).localeCompare(b.name)).map(p => `<b>${esc(p.name)}</b> · ${esc(storeInfo(p.store).name)}`).join("<br>")}</div><div class="muted" style="font-size:.72rem;padding-left:14px;">Usually hired after the HR report was run, or a suggested match you said was a different person.</div></details>` : ""}`;
  }
  /* ---------- Settings → Name spelling and Home ZIPs: lists to fix, one card per District Manager under their Director ----------
     Each card is made to be screenshotted into an email on its own, so it says whose it is and what the columns are. */
  const nPeople = n => `${n} ${n === 1 ? "person" : "people"}`, nStores = n => `${n} ${n === 1 ? "store" : "stores"}`;
  // items: [{ num: store number, name: person, … }]; card(items) draws the rows of one District Manager's card
  function fixBoard(items, card) {
    const NODO = "No Director", tree = new Map();
    items.forEach(x => { const s = storeInfo(x.num), o = s.doName || NODO, d = s.dmName || "No District Manager"; x.store = s.name || "#" + x.num;
      if (!tree.has(o)) tree.set(o, new Map()); const g = tree.get(o); if (!g.has(d)) g.set(d, []); g.get(d).push(x); });
    const last = (a, b) => (a === NODO) - (b === NODO) || (a === "No District Manager") - (b === "No District Manager") || a.localeCompare(b);
    const count = xs => `${nPeople(xs.length)} · ${nStores(new Set(xs.map(x => x.store)).size)}`;
    return [...tree.keys()].sort(last).map(o => { const g = tree.get(o), all = [].concat(...g.values());
      return `<div class="fixdo"><h3>${o === NODO ? NODO : `Director ${esc(o)}`} <span>${count(all)}</span></h3><div class="hrdm">${[...g.keys()].sort(last).map(d => { const xs = g.get(d).sort((a, b) => a.store.localeCompare(b.store) || String(a.name).localeCompare(b.name));
        return `<section><h4>${esc(d)} <span>${count(xs)}</span></h4>${card(xs)}</section>`; }).join("")}</div></div>`; }).join("");
  }
  // Everyone whose RTI name doesn't match the HR report (Paycom): k "spell" (same person, two spellings) or "none" (not found there).
  // null until the HR report is loaded. sure: false = only a guess, someone should check it's the same person.
  function hrMismatchRows() {
    if (!(LM.hrRows || []).length) return null;
    const links = (LM.hrLinks || {}).links || {}, byKey = {}; LM.hrRows.forEach(r => byKey[hrKey(r)] = r);
    const { sugg, miss } = hrPlan(LM.hrRows), I = hrIndex(LM.hrRows), out = [];
    const hrName = r => cleanName(r.f + " " + r.l);
    const spell = (eid, p, r, why, sure) => out.push({ k: "spell", eid, num: p.store, name: p.name, hr: hrName(r), why, job: r.d || "", sure });
    Object.entries(links).forEach(([eid, key]) => { const p = LM.people[eid], r = byKey[key]; if (!p || !r || p.status === "inactive") return;
      const now = hrMatch(I, p.name, p.store); if (now && hrKey(now) === key) return;   // fixed since it was confirmed
      const g = hrSuggest([r], p.name, p.store, new Set()); spell(eid, p, r, g ? g.why : "", true); });
    sugg.forEach(x => spell(x.eid, x.p, x.row, x.why, x.strong));
    miss.forEach(p => out.push({ k: "none", eid: p._id, num: p.store, name: p.name }));
    const mine = typeof adminStores === "function" ? adminStores() : null;   // an admin for some stores only sees those
    return mine ? out.filter(x => mine.has(String((storeInfo(x.num).node || {}).num || x.num))) : out;
  }
  function renderSpellPane() {
    const el = $("setPaneSpell"); if (!el) return;
    if (!(typeof isAdmin === "function" && isAdmin())) { el.innerHTML = ""; return; }
    const rows = hrMismatchRows();
    if (!rows) { el.innerHTML = `<div class="empty">Import the HR report in Uploads first.</div>`; return; }
    const sp = rows.filter(r => r.k === "spell"), none = rows.filter(r => r.k === "none");
    const upFirst = v => v.charAt(0).toUpperCase() + v.slice(1);
    const spellCard = xs => `<div class="fixr sp h"><span>RTI</span><span></span><span>Paycom</span><span>Store</span></div>${xs.map(x => `<div class="fixr sp"><b>${esc(x.name)}</b><span class="muted">↔</span><b>${esc(x.hr)}</b><span>${esc(x.store)}</span><span class="why">${x.sure ? "" : `<span class="pill warn">Same person?</span> `}${esc([upFirst(x.why), x.job].filter(Boolean).join(" · "))}</span></div>`).join("")}`;
    const noneCard = xs => `<div class="fixr no h"><span>RTI</span><span>Store</span></div>${xs.map(x => `<div class="fixr no"><b>${esc(x.name)}</b><span>${esc(x.store)}</span></div>`).join("")}`;
    el.innerHTML = `<div class="fixbar"><b>Make the names match in RTI and Paycom.</b><span class="r"><button class="btn xs" id="spCopy">Copy for Excel</button> <button class="btn xs" id="spCsv">⬇ CSV</button></span></div>
      <div class="sect">Spelled differently (${sp.length})</div>${sp.length ? fixBoard(sp, spellCard) : `<div class="empty">Every name matches.</div>`}
      ${none.length ? `<details class="fixmore"${ui.spellNone ? " open" : ""}><summary>Not found in Paycom (${none.length})</summary>${fixBoard(none, noneCard)}</details>` : ""}`;
    const det = el.querySelector(".fixmore"); if (det) det.addEventListener("toggle", () => { ui.spellNone = det.open; });
    const lines = () => [["Director", "District Manager", "Store", "RTI name", "Paycom name", "Status"]].concat(rows.map(r => { const s = storeInfo(r.num); return [s.doName || "", s.dmName || "", s.name || "#" + r.num, r.name, r.hr || "", r.k === "none" ? "Not found in Paycom" : r.sure ? "Spelled differently" : "Check if same person"]; })
      .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]) || a[5].localeCompare(b[5]) * -1 || a[2].localeCompare(b[2])));
    $("spCopy").onclick = () => navigator.clipboard.writeText(lines().map(l => l.join("\t")).join("\n")).then(() => toast("Copied: paste into Excel or an email"), () => toast("Couldn't copy"));
    $("spCsv").onclick = () => { const csv = lines().map(l => l.map(v => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\r\n");
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv" })); a.download = "name-spelling.csv"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
  }
  window.renderSpellPane = renderSpellPane;
  window.LMFix = { board: fixBoard, rows: hrMismatchRows };
  ["leadmi-data", "leadmi-scope"].forEach(ev => window.addEventListener(ev, () => { if (LMSettings.showing("spell")) renderSpellPane(); }));
  async function applyImport() {
    if (!plan) return;
    if (!fsReady()) { toast("Database not connected"); return; }
    const P = pending.punches, R = pending.payroll;
    const btn = $("labImpApply"); btn.disabled = true; btn.textContent = "Saving…";
    const who = typeof sessionName === "function" ? sessionName() : "editor", now = Date.now();
    try {
      const ops = [];
      if (P) {
        const byDoc = {};
        P.rows.forEach(p => { const id = p.store + "_" + monthOf(p.date); (byDoc[id] = byDoc[id] || { store: p.store, month: monthOf(p.date), group: p.group, rows: [] }).rows.push(p); });
        monthsBetween(plan.from, plan.to).forEach(m => Object.values(dayDocs).filter(d => d.month === m && !byDoc[d._id]).forEach(d => byDoc[d._id] = { store: d.store, month: m, group: d.group, rows: [] }));
        Object.entries(byDoc).forEach(([id, x]) => {
          const kept = ((dayDocs[id] || {}).punches || []).filter(q => q.d < plan.from || q.d > plan.to);
          const punches = kept.concat(x.rows.map(packP));
          const doc = { store: x.store, month: x.month, group: x.group || (dayDocs[id] || {}).group || "", punches, updatedAt: now };
          dayDocs[id] = Object.assign({ _id: id }, doc);
          ops.push(["labor_days", id, doc]);
        });
      }
      let payRows = null;
      if (R) {
        const pf = ($("labPayFrom") || {}).value || plan.payFrom, pt = ($("labPayTo") || {}).value || plan.payTo;
        payRows = R.rows;
        ops.push(["labor_payroll", pf + "_" + pt, { from: pf, to: pt, rows: R.rows.map(packPay), importedAt: now, by: who, file: R.name, updatedAt: now }]);
      }
      // people
      const people = Object.assign({}, LM.people || {});
      const touch = (eid, fn) => { const p = people[eid] = Object.assign({ events: [] }, people[eid] || {}); fn(p); p.updatedAt = now; ops.push(["labor_people", eid, Object.fromEntries(Object.entries(p).filter(([k]) => k !== "_id" && k !== "rate"))]); };
      if (P) {
        const hireSet = new Set(plan.hires.map(x => x.eid)), reSet = new Set(plan.rehires.map(x => x.eid)), trSet = new Set(plan.transfers.map(x => x.eid));
        const histSet = new Set((plan.history || []).map(x => x.eid)), unSet = new Set((plan.unhire || []).map(x => x.eid));
        Object.entries(plan.seen).forEach(([eid, s]) => touch(eid, p => {
          p.name = p.name || s.name; if (!p.firstSeen || s.first < p.firstSeen) p.firstSeen = s.first;
          if (!plan.newest) {   // history only: keep today's status and store
            if (histSet.has(eid)) { p.name = s.name; p.lastSeen = s.last; p.store = s.store; p.role = s.role; p.status = "inactive"; }
            else if (s.last > (p.lastSeen || "")) p.lastSeen = s.last;
            if (unSet.has(eid)) p.events = p.events.filter(e => !(e.t === "hire" && e.d > s.first));
            return;
          }
          p.name = s.name;
          if (histSet.has(eid) && plan.history.find(x => x.eid === eid).past) { if (!p.lastSeen || s.last >= p.lastSeen) { p.lastSeen = s.last; p.store = s.store; p.role = s.role; } p.status = "inactive"; return; }
          if (!p.lastSeen || s.last >= p.lastSeen) { p.lastSeen = s.last; p.store = s.store; p.role = s.role; }
          if (hireSet.has(eid)) p.events.push({ t: "hire", d: s.first, store: s.store, role: s.role });
          if (reSet.has(eid)) p.events.push({ t: "rehire", d: s.first, store: s.store, role: s.role });
          if (trSet.has(eid)) p.events.push({ t: "transfer", d: s.first, store: s.store, role: s.role, from: plan.transfers.find(x => x.eid === eid).was.store || "" });
          p.status = "active";
        }));
        plan.checks.forEach(t => touch(t._id, p => { p.status = "check"; p.checkSince = plan.to; p.events.push({ t: "check", d: plan.to, last: t.lastSeen, store: t.store, role: t.role }); }));
        plan.terms.forEach(t => touch(t._id, p => { p.status = "inactive"; p.events.push({ t: "term", d: plan.from, last: t.lastSeen, store: t.store, role: t.role, auto: true }); }));
      }
      if (payRows) payRows.forEach(r => touch(r.empId, p => { p.payRole = r.role; if (!p.name) p.name = payName(r.name); if (!p.store) p.store = r.store; if (!p.status) p.status = "active"; }));
      if (P) ops.push(["labor_imports", String(now), { updatedAt: now, at: now, by: who, from: plan.from, to: plan.to, files: [P && P.name, R && R.name].filter(Boolean), counts: { punches: P.rows.length, people: Object.keys(plan.seen).length, hires: plan.hires.length, rehires: plan.rehires.length, transfers: plan.transfers.length, checks: plan.checks.length, terms: plan.terms.length }, baseline: plan.baseline }]);
      if (pending.hr) ops.push(["labor_hr", "roster", { rows: pending.hr.rows, at: now, by: who, file: pending.hr.name, updatedAt: now }]);
      const boxes = [...document.querySelectorAll("#labImpList .hr-link")];
      if (boxes.length) {
        const L = { links: Object.assign({}, (LM.hrLinks || {}).links), rejects: Object.assign({}, (LM.hrLinks || {}).rejects) };
        boxes.forEach(b => { const e = b.dataset.eid, k = b.dataset.key;
          // Unticked pairs are left alone (not saved as "different people"), so only exact matches apply by default.
          if (b.checked) { L.links[e] = k; if (L.rejects[e]) L.rejects[e] = L.rejects[e].filter(x => x !== k); } });
        const nOk = boxes.filter(b => b.checked).length;
        if (nOk) ops.push(["labor_hr", "links", { links: L.links, rejects: L.rejects, by: who, updatedAt: now }]);
        log("info", `HR name matches: ${nOk} confirmed, ${boxes.length - nOk} left alone (not matched)`);
      }
      // dedupe ops (last write wins) and commit in batches
      const final = new Map(); ops.forEach(([c, id, d]) => final.set(c + "/" + id, [c, id, d]));
      const all = [...final.values()].map(([c, id, d]) => { const x = clean(d); return [c, id, x, sizeOf(x)]; });
      const big = all.filter(o => o[3] > 1000000);
      if (big.length) {
        const list = big.map(([c, id, , n]) => `${c}/${id}: ${(n / 1048576).toFixed(2)} MB`).join("\n");
        log("error", `${big.length} record${big.length === 1 ? " is" : "s are"} over the database's 1 MB limit, so nothing was saved`, list + "\nSend the copied log to IT.");
        throw Object.assign(new Error("record over 1 MB"), { code: "invalid-argument", handled: true });
      }
      // batches of ≤450 writes and ≤4 MB, well under Firestore's 500-write / 10 MB request limits
      const batches = []; let cur = [], bytes = 0;
      all.forEach(o => { if (cur.length && (cur.length >= 450 || bytes + o[3] > 4e6)) { batches.push(cur); cur = []; bytes = 0; } cur.push(o); bytes += o[3]; });
      if (cur.length) batches.push(cur);
      const kinds = all.reduce((m, o) => (m[o[0]] = (m[o[0]] || 0) + 1, m), {});
      log("info", `Saving ${all.length.toLocaleString()} records in ${batches.length} step${batches.length === 1 ? "" : "s"}`, Object.entries(kinds).map(([k, n]) => `${k}: ${n}`).join(" · ") + ` · ${(all.reduce((a, o) => a + o[3], 0) / 1048576).toFixed(1)} MB`);
      for (let i = 0; i < batches.length; i++) {
        const bt = batches[i], b = FS.writeBatch(FS.db); bt.forEach(([c, id, d]) => b.set(FS.doc(FS.db, c, id), d));
        try { await b.commit(); }
        catch (e) {
          const x = explainFs(e, `Saving step ${i + 1} of ${batches.length}`);
          const what = bt.map(o => `${o[0]}/${o[1]} (${(o[3] / 1024).toFixed(0)} KB)`);
          log("error", x.short, x.detail + `\nsteps already saved: ${i} of ${batches.length}\nrecords in the failed step (${bt.length}, ${(bt.reduce((a, o) => a + o[3], 0) / 1048576).toFixed(2)} MB):\n` + what.slice(0, 40).join("\n") + (what.length > 40 ? `\n… and ${what.length - 40} more` : ""));
          if (i) log("info", "Importing the same file again is safe", "Saved dates are replaced, not doubled.");
          throw Object.assign(e, { handled: true, short: x.short });
        }
        log("ok", `Saved step ${i + 1} of ${batches.length}`, `${bt.length} records`);
        btn.textContent = `Saving… ${Math.round((i + 1) / batches.length * 100)}%`;
      }
      log("ok", "Import finished");
      toast(P ? `Imported ${dayLabel(plan.from, true)} – ${dayLabel(plan.to, true)}` : R ? "Payroll imported" : "HR report imported: start dates and salaries");
      $("labImpModal").classList.remove("active");
      LMUploads.next();   // sales files from the same drop
      loadedMonths = new Set(); dayDocs = {}; if (FSync.refresh) FSync.refresh("labor_days");
      if (P && FSync.markMoved) await FSync.markMoved("labor_people");   // someone may have changed store: GMs' copies reload once
      await loadData();
    } catch (e) {
      console.warn("import", e);
      if (!e.handled) { const x = explainFs(e, "Import"); log("error", x.short, x.detail + "\n" + String(e && e.stack || "")); e.short = x.short; }
      $("labImpErr").textContent = "Import failed. " + (e.short || "See the import log below for details.");
    }
    btn.textContent = "Apply to database"; btn.disabled = false;
  }

  /* ---------- render ---------- */
  function payPeriods() {   // every pay period that has punches, newest first
    const av = LM.available; if (!av) return [];
    const out = []; for (let p = periodOf(av.to); p.to >= av.from; p = periodOf(addDays(p.from, -1))) out.push(p);
    return out;
  }
  function fillPeriods() {
    const opts = payPeriods().map(p => [p.from + "_" + p.to, `Pay period ${dayLabel(p.from, true)} – ${dayLabel(p.to, true)}`]);
    (LM.payrollPeriods || []).forEach(p => { const k = p.from + "_" + p.to; if (!opts.some(o => o[0] === k)) opts.push([k, `Payroll file ${dayLabel(p.from, true)} – ${dayLabel(p.to, true)}`]); });
    const list = payPeriods(), i = list.findIndex(p => p.from === ui.from && p.to === ui.to), cur0 = periodOf(ui.from || (LM.available || {}).to || PAY_ANCHOR);
    const prev = i >= 0 ? list[i + 1] : list.find(p => p.to < cur0.from) , next = i >= 0 ? list[i - 1] : list.slice().reverse().find(p => p.from > cur0.from);
    $("labPrev").disabled = !prev; $("labNext").disabled = !next;
    const cur = ui.from + "_" + ui.to;
    $("labPeriod").innerHTML = `<option value="">Custom dates</option>` + opts.map(([k, l]) => `<option value="${k}"${k === cur ? " selected" : ""}>${esc(l)}</option>`).join("");
  }
  // Hires, departures and transfers recorded by imports, within the selected dates and stores
  function changesCard(shown) {
    const nums = new Set(shown.map(s => s.num));
    const ev = [];
    Object.values(LM.people || {}).forEach(p => (p.events || []).forEach(e => { if (e.d >= ui.from && e.d <= ui.to && nums.has(e.store)) ev.push(Object.assign({ name: p.name }, e)); }));
    if (!ev.length && !(LM.imports || []).some(i => !i.baseline)) return checkCard(nums) + `<div class="card"><h2>Hires &amp; departures${tipHtml("Each new punch file is compared with what is already saved: new names show as hires, people with no punches since the last file show as departures, and home-store changes show as transfers.")}</h2><div class="muted" style="font-size:.8rem;">Starts with the next punch import.</div></div>`;
    const lab = { hire: ["New hire", "ok"], rehire: ["Rehire", "ok"], term: ["Left", "bad"], transfer: ["Transfer", "info"], check: ["Check with GM", "warn"], leave: ["Still employed", "info"] };
    const c = k => ev.filter(e => e.t === k).length;
    ev.sort((a, b) => b.d.localeCompare(a.d));
    return checkCard(nums) + `<div class="card"><h2>Hires &amp; departures <span class="r">${dayLabel(ui.from, true)} – ${dayLabel(ui.to, true)}</span></h2>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">${["hire", "rehire", "check", "term", "transfer"].map(k => `<span class="pill ${lab[k][1]}">${c(k)} ${k === "check" ? "check with GM" : lab[k][0].toLowerCase() + (c(k) === 1 || k === "term" ? "" : "s")}</span>`).join("")}</div>
      ${ev.length ? `<button class="btn xs" data-evshow aria-expanded="${!!ui.showEv}">${ui.showEv ? "▾ Hide the list" : `▸ Show all ${ev.length}`}</button>` : ""}${ev.length && ui.showEv ? `<div class="tbl-wrap" style="max-height:260px;margin-top:8px;"><table class="t"><thead><tr><th class="l">Date</th><th class="l">Change</th><th class="l">Name</th><th class="l">Store</th><th class="l">Role</th></tr></thead><tbody>${ev.map(e => `<tr><td class="l">${dayLabel(e.d, true)}</td><td class="l"><span class="pill ${lab[e.t][1]}">${lab[e.t][0]}</span></td><td class="l">${esc(e.name)}</td><td class="l">${esc(storeInfo(e.store).name)}${e.t === "transfer" && e.from ? ` <span class="muted">from ${esc(storeInfo(e.from).name)}</span>` : ""}</td><td class="l">${esc((ROLE[e.role] || {}).label || e.role || "")}${(e.t === "term" || e.t === "check") && e.last ? ` <span class="muted">· last punch ${dayLabel(e.last, true)}</span>` : ""}</td></tr>`).join("")}</tbody></table></div>` : ev.length ? "" : `<div class="muted" style="font-size:.8rem;">No changes in these dates.</div>`}</div>`;
  }
  // People with no punches for 2 weeks: HR asks the GM, then marks them left or still employed (vacation, leave)
  function checkCard(nums) {
    const list = Object.entries(LM.people || {}).filter(([, p]) => p.status === "check" && nums.has(p.store)).map(([eid, p]) => Object.assign({ eid }, p)).sort((a, b) => String(a.lastSeen).localeCompare(b.lastSeen));
    if (!list.length) return "";
    const admin = typeof isAdmin === "function" && isAdmin();
    return `<div class="card"><h2>Check with the GM (${list.length})${tipHtml(`No punches for 2 weeks. They might be on vacation or leave, so they stay on the roster. Ask the GM, then mark each one. Anyone still unmarked with no punches ${GONE_DAYS / 7} weeks after their last one is counted as left at the next import.`)}<span class="r"><button class="btn xs" data-chkshow aria-expanded="${!!ui.showChk}">${ui.showChk ? "▾ Hide" : `▸ Show ${list.length}`}</button></span></h2>
      ${ui.showChk ? "" : `<div class="muted" style="font-size:.8rem;">${list.length} ${list.length === 1 ? "person has" : "people have"} no punches for 2 weeks. Oldest last punch ${dayLabel(list[0].lastSeen, true)}.</div>`}<div class="tbl-wrap" style="max-height:260px;"${ui.showChk ? "" : " hidden"}><table class="t"><thead><tr><th class="l">Name</th><th class="l">Store</th><th class="l">Last punch</th>${admin ? `<th class="l"></th>` : ""}</tr></thead><tbody>${list.map(p => `<tr><td class="l"><b>${esc(p.name)}</b></td><td class="l">${esc(storeInfo(p.store).name)}</td><td class="l">${dayLabel(p.lastSeen, true)}</td>${admin ? `<td class="l" style="white-space:nowrap;"><button class="btn xs" data-pstat="inactive" data-eid="${esc(p.eid)}">Left</button> <button class="btn xs" data-pstat="leave" data-eid="${esc(p.eid)}">Still employed</button></td>` : ""}</tr>`).join("")}</tbody></table></div></div>`;
  }
  async function setPersonStatus(eid, status) {
    if (!(typeof isAdmin === "function" && isAdmin()) || !fsReady()) return;
    const all = (LM._all && LM._all.people) || LM.people, p = all[eid]; if (!p) return;
    const now = Date.now(), who = typeof sessionName === "function" ? sessionName() : "admin";
    const ev = (p.events || []).concat([{ t: status === "inactive" ? "term" : "leave", d: new Date().toISOString().slice(0, 10), last: p.lastSeen, store: p.store, role: p.role, by: who }]);
    try {
      await FS.setDoc(FS.doc(FS.db, "labor_people", eid), { status, statusBy: who, statusAt: now, events: ev, updatedAt: now }, { merge: true });
      Object.assign(p, { status, statusBy: who, statusAt: now, events: ev, updatedAt: now });
      if (LM.people[eid] && LM.people[eid] !== p) Object.assign(LM.people[eid], p);
      toast(status === "inactive" ? `${p.name} marked as left` : `${p.name} kept on the roster`);
      invalidate(); renderLabor(); fire();
    } catch (e) { toast("Couldn't save: " + (window.fsErrorText ? fsErrorText(e) : e.message)); }
  }
  function fillDmFilter(list) {
    const seen = {}; list.forEach(s => { const k = s.info.dmId || s.info.dmName; if (!seen[k]) seen[k] = s.info.dmName; });
    const opts = Object.entries(seen).sort((a, b) => a[1].localeCompare(b[1]));
    $("labDm").innerHTML = `<option value="">All District Managers</option>` + opts.map(([k, n]) => `<option value="${esc(k)}"${ui.dm === k ? " selected" : ""}>${esc(n)}</option>`).join("");
  }
  function syncInputs() { const r = LM.available; ["labFrom", "labTo"].forEach(id => { $(id).min = r ? r.from : ""; $(id).max = r ? r.to : ""; }); $("labFrom").value = ui.from; $("labTo").value = ui.to; }
  const legendHTML = () => `<span class="legend">${ROLES.map(r => `<span><i style="background:${r.color}"></i>${r.label}</span>`).join("")}</span>`;

  function renderLabor() {
    const body = $("labBody"); if (!body) return;
    if (typeof SESSION !== "undefined" && !SESSION) { body.innerHTML = ""; return; }
    if (window.currentTabName && currentTabName() !== "labor") return;   // not on screen: setTab draws it when someone opens Labor
    syncInputs();
    if (!LM.punches.length) {
      $("labNote").textContent = "";
      if (LM.loadError) { body.innerHTML = `<div class="card empty empty-card" style="padding:30px 20px;"><h3>Couldn't load labor data</h3><p>${esc(LM.loadError)}</p></div>`; return; }
      body.innerHTML = `<div class="card empty empty-card" style="padding:40px 20px;"><h3>No labor data yet</h3><p>${typeof isAllAdmin === "function" && isAllAdmin() ? "Import" : "An admin imports"} <b>TimePunches.csv</b> and <b>Payroll.csv</b> to see hours, overtime, labor cost and headcount for every store. Add a new punch file every pay period to build history and track hires and departures.</p>${typeof isAllAdmin === "function" && isAllAdmin() ? `<p style="margin-top:12px;"><button class="btn primary" onclick="openLaborImport()">⬆ Import labor CSVs</button></p>` : ""}</div>`;
      return;
    }
    const all = getCache().list;
    fillDmFilter(all); fillPeriods();
    const q = ui.q.toLowerCase();
    const shown = all.filter(s => (!ui.dm || (s.info.dmId || s.info.dmName) === ui.dm) && (!q || s.num.includes(q) || s.info.name.toLowerCase().includes(q) || String(s.info.dmName).toLowerCase().includes(q)));
    if (LM.costs) $("labNote").innerHTML = tipHtml(`Hours come from time punches. ${usePayrollOT() ? "Overtime comes from the payroll file." : `Overtime is estimated from punches: hours over ${OT_THRESHOLD} in a ${OT_WEEK_START === 1 ? "Mon–Sun" : "Sun–Sat"} week.`} Cost = hours × the store's average cost per hour for that pay period, hourly and salaried staff together.`, "How it's calculated");
    else $("labNote").innerHTML = usePayrollOT()
      ? tipHtml("Hours come from time punches and overtime from the payroll file. Cost = pay rate × regular hours + 1.5× pay rate on overtime. People with no payroll rate yet use their store's typical rate for their role. Salaried managers cost their annual salary from the HR report, spread over the days shown and split by hours if they work at more than one store.", "How it's calculated")
      : tipHtml(`This date range doesn't match a payroll period, so overtime is estimated from punches: hours over ${OT_THRESHOLD} in a ${OT_WEEK_START === 1 ? "Mon–Sun" : "Sun–Sat"} week. Salaried managers cost their annual salary from the HR report, spread over the days shown.`, "Overtime estimated");
    const pay = typeof canSeePay === "function" && canSeePay();   // a store's salaried total is one or two people's pay
    const T = { hours: 0, hourly: 0, ot: 0, cost: 0, hcost: 0, sal: 0, salMissing: 0, unc: 0, hc: 0, roles: {}, days: {} };
    shown.forEach(s => {
      T.hours += s.hours; T.hourly += s.hourlyHours; T.ot += s.otHours; T.cost += s.cost; T.hcost += s.hcost; T.sal += pay ? s.salCost : 0; T.salMissing += s.salMissing || 0; T.unc += s.uncostedHours; T.hc += s.hc;
      ROLES.forEach(r => T.roles[r.key] = (T.roles[r.key] || 0) + (s.headcount[r.key] || 0));
      Object.entries(s.days).forEach(([d, v]) => { const D = T.days[d] || (T.days[d] = {}); Object.entries(v).forEach(([r, h]) => D[r] = (D[r] || 0) + h); });
    });
    const otp = pct(T.ot, T.hourly);
    const nDays = Math.max(1, Math.round((new Date(ui.to) - new Date(ui.from)) / 864e5) + 1);
    let h = `<div class="strip">
      <div class="stat"><div class="l">Stores</div><div class="v">${shown.length}</div><div class="s">${dayLabel(ui.from, true)} – ${dayLabel(ui.to, true)} · ${nDays} day${nDays === 1 ? "" : "s"}</div></div>
      <div class="stat"><div class="l">Hours worked</div><div class="v">${nf0.format(T.hours)}</div><div class="s">${nf0.format(T.hours / nDays)} / day · ${nf0.format(T.unc)} salaried</div></div>
      <div class="stat ${otp >= OT_BAD_PCT ? "bad" : otp >= OT_WARN_PCT ? "warn" : ""}"><div class="l">Overtime${usePayrollOT() ? "" : " (est.)"}</div><div class="v">${nf0.format(T.ot)} <span style="font-size:.9rem;">hrs</span></div><div class="s">${nf1.format(otp)}% of hourly hours</div></div>
      <div class="stat"><div class="l">Est. labor cost</div><div class="v">${usd0.format(T.cost)}</div><div class="s">${T.sal ? `${usd0.format(T.hcost)} hourly · ${usd0.format(T.sal)} salaried${T.salMissing ? tipHtml(`${T.salMissing} salaried manager${T.salMissing === 1 ? " has" : "s have"} no salary on file (not matched in the HR report), so ${T.salMissing === 1 ? "they aren't" : "they aren't"} costed.`) : ""}` : LM.costs || !pay ? `${usd2.format(T.hours ? T.cost / T.hours : 0)} / hr avg, everyone` : `hourly staff · ${usd2.format(T.hourly ? T.hcost / T.hourly : 0)} / hr avg`}</div></div>
      <div class="stat"><div class="l">Headcount</div><div class="v">${nf0.format(T.hc)}</div><div class="s">${ROLES.map(r => `${T.roles[r.key] || 0} ${r.label.toLowerCase()}`).join(" · ")}</div></div>
    </div>`;
    const sel = ui.sel && all.find(x => x.num === ui.sel || (x.info.node && x.info.node.num === ui.sel));
    h += `<div class="layout2 ${sel ? "has-detail" : ""}"><div style="min-width:0;">`;
    h += `<div class="card"><h2>Hours by day <span class="r">${legendHTML()}</span></h2>${dayChart(T.days, "labChartAll")}</div>`;
    h += changesCard(shown);
    const nDm = new Set(shown.map(s => s.info.dmId || s.info.dmName)).size, canFold = ui.sort === "dm" && !ui.dm && !ui.q && nDm > 1;
    h += `<div class="card"><h2>Stores by District Manager${tipHtml("Click a District Manager to show their stores, then a store to see its people and day-by-day hours.")}${canFold ? `<span class="r"><button class="btn xs" data-fold="${ui.open.size >= nDm ? "none" : "all"}">${ui.open.size >= nDm ? "Collapse all" : "Expand all"}</button></span>` : ""}</h2>${storeTable(shown, sel)}</div>`;
    h += `</div>${sel ? detailHTML(sel) : ""}</div>`;
    body.innerHTML = h;
    wireChart("labChartAll", T.days);
    if (sel) wireChart("labChartStore", sel.days);
  }

  function dayChart(days, id, W = 900) {
    const keys = []; for (let d = new Date(ui.from + "T12:00:00"); d <= new Date(ui.to + "T12:00:00"); d.setDate(d.getDate() + 1)) keys.push(d.toISOString().slice(0, 10));
    const tot = k => ROLES.reduce((a, r) => a + ((days[k] || {})[r.key] || 0), 0);
    const max = Math.max(1, ...keys.map(tot));
    const step = Math.pow(10, Math.floor(Math.log10(max))); const nice = [1, 2, 2.5, 5, 10].map(m => m * step).find(m => max / m <= 5) || step * 10;
    const top = Math.ceil(max / nice) * nice;
    const H = W < 600 ? 170 : 200, L = 44, B = 22, Tm = 8, pw = W - L - 6, ph = H - B - Tm;
    const bw = pw / keys.length, barW = Math.max(3, Math.min(34, bw - 4));
    let s = `<div class="chart-wrap" id="${id}"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Hours worked per day, stacked by role">`;
    for (let v = 0; v <= top; v += nice) { const y = Tm + ph - (v / top) * ph; s += `<line class="grid" x1="${L}" x2="${W - 6}" y1="${y}" y2="${y}"/><text class="ax" x="${L - 6}" y="${y + 3}" text-anchor="end">${nf0.format(v)}</text>`; }
    const every = Math.ceil(keys.length / (W < 600 ? 7 : 16));
    keys.forEach((k, i) => {
      const x = L + i * bw + (bw - barW) / 2; let y = Tm + ph;
      const segs = ROLES.map(r => ({ r, v: (days[k] || {})[r.key] || 0 })).filter(z => z.v > 0);
      segs.forEach((z, j) => {
        const hgt = (z.v / top) * ph; y -= hgt;
        const isTop = j === segs.length - 1, g = segs.length > 1 && !isTop ? 2 : 0;
        if (isTop) s += `<path d="${roundTop(x, y, barW, hgt, Math.min(4, barW / 2, hgt))}" fill="${z.r.color}"/>`;
        else s += `<rect x="${x}" y="${y + g}" width="${barW}" height="${Math.max(0, hgt - g)}" fill="${z.r.color}"/>`;
      });
      if (i % every === 0) s += `<text class="ax" x="${x + barW / 2}" y="${H - 6}" text-anchor="middle">${dayLabel(k)}</text>`;
      s += `<rect class="hit" data-k="${k}" x="${L + i * bw}" y="${Tm}" width="${bw}" height="${ph}"/>`;
    });
    return s + `</svg><div class="tip"></div></div>`;
  }
  function roundTop(x, y, w, h, r) { if (h <= 0) return ""; r = Math.max(0, r); return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`; }
  function wireChart(id, days) {
    const wrap = $(id); if (!wrap) return; const tip = wrap.querySelector(".tip");
    wrap.querySelectorAll(".hit").forEach(el => {
      el.addEventListener("mousemove", ev => {
        const k = el.dataset.k, d = days[k] || {}; const tot = ROLES.reduce((a, r) => a + (d[r.key] || 0), 0);
        tip.innerHTML = `<b>${dayLabel(k, true)}</b> · ${h1(tot)} hrs` + ROLES.slice().reverse().filter(r => d[r.key]).map(r => `<div class="row"><i style="background:${r.color}"></i>${r.label}<span class="num">${h1(d[r.key])}</span></div>`).join("");
        tip.style.display = "block";
        const b = wrap.getBoundingClientRect(); let x = ev.clientX - b.left + 14; if (x + tip.offsetWidth > b.width) x = ev.clientX - b.left - tip.offsetWidth - 14;
        tip.style.left = x + "px"; tip.style.top = Math.max(0, ev.clientY - b.top - 20) + "px";
      });
      el.addEventListener("mouseleave", () => tip.style.display = "none");
    });
  }

  const COLS = [
    { k: "name", l: "Store", cls: "l", v: s => s.info.name },
    ...ROLES.map(r => ({ k: "hc_" + r.key, l: r.label, v: s => s.headcount[r.key] || 0, f: v => v || `<span class="muted">0</span>` })),
    { k: "hc", l: "Headcount", v: s => s.hc, f: v => `<b>${v}</b>` },
    { k: "hours", l: "Hours", v: s => s.hours, f: v => nf0.format(v) },
    { k: "otHours", l: "OT hrs", v: s => s.otHours, f: v => h1(v) },
    { k: "otPct", l: "OT %", v: s => s.otPct, f: v => `<span class="pill ${otClass(v)}">${nf1.format(v)}%</span>` },
    { k: "cost", l: "Est. cost", v: s => s.cost, f: v => usd0.format(v) },
    { k: "avgRate", l: "$ / hr", v: s => s.avgRate, f: v => usd2.format(v) },
    { k: "perHead", l: "Hrs / head", v: s => s.hc ? s.hours / s.hc : 0, f: v => h1(v) }
  ];
  function storeTable(list, sel) {
    const col = COLS.find(c => c.k === ui.sort);
    const sorter = (a, b) => { if (!col) return a.info.name.localeCompare(b.info.name); const va = col.v(a), vb = col.v(b); return (typeof va === "string" ? va.localeCompare(vb) : va - vb) * ui.dir; };
    const groups = {};
    list.forEach(s => { const k = s.info.dmId || s.info.dmName; (groups[k] = groups[k] || { key: k, name: s.info.dmName, doName: s.info.doName, known: !!s.info.dmId, stores: [] }).stores.push(s); });
    const gl = Object.values(groups).sort((a, b) => (b.known - a.known) || a.name.localeCompare(b.name));
    let h = `<div class="tbl-wrap"><table class="t"><thead><tr>${COLS.map(c => `<th class="${c.cls || ""} ${ui.sort === c.k ? "sorted" : ""}" data-sort="${c.k}">${c.k.startsWith("hc_") ? `<span class="roledot" style="background:${ROLE[c.k.slice(3)].color}"></span>` : ""}${c.l}${ui.sort === c.k ? (ui.dir > 0 ? " ▲" : " ▼") : ""}</th>`).join("")}</tr></thead><tbody>`;
    const row = s => `<tr class="st ${sel === s ? "sel" : ""}" data-store="${esc(s.num)}">${COLS.map(c => c.k === "name" ? `<td class="l"><span class="sname">${esc(s.info.name.replace(/ · #\d+$/, ""))}</span><span class="snum">#${esc(s.info.node ? s.info.node.num : s.num)}</span></td>` : `<td>${c.f(c.v(s))}</td>`).join("")}</tr>`;
    const sub = (label, extra, arr) => {
      const a = { hc: 0, hours: 0, ot: 0, hourly: 0, cost: 0, hcost: 0, roles: {} };
      arr.forEach(s => { a.hc += s.hc; a.hours += s.hours; a.ot += s.otHours; a.hourly += s.hourlyHours; a.cost += s.cost; a.hcost += s.hcost; ROLES.forEach(r => a.roles[r.key] = (a.roles[r.key] || 0) + (s.headcount[r.key] || 0)); });
      const p = pct(a.ot, a.hourly);
      return `<td class="l">${label}${extra ? ` <span class="sub">${extra}</span>` : ""}</td>${ROLES.map(r => `<td>${a.roles[r.key]}</td>`).join("")}<td>${a.hc}</td><td>${nf0.format(a.hours)}</td><td>${h1(a.ot)}</td><td><span class="pill ${otClass(p)}">${nf1.format(p)}%</span></td><td>${usd0.format(a.cost)}</td><td>${usd2.format(a.hourly ? a.hcost / a.hourly : 0)}</td><td>${h1(a.hc ? a.hours / a.hc : 0)}</td>`;
    };
    const allOpen = !!(ui.dm || ui.q) || gl.length <= 1;
    const isOpen = g => allOpen || ui.open.has(g.key) || (sel && g.stores.includes(sel));
    if (ui.sort === "dm") gl.forEach(g => { const o = isOpen(g); h += `<tr class="grp ${allOpen ? "" : "tog"}" ${allOpen ? "" : `data-dmk="${esc(g.key)}" tabindex="0" role="button" aria-expanded="${o}"`}>${sub((allOpen ? "" : `<span class="car">${o ? "▾" : "▸"}</span>`) + esc(g.name), `${g.stores.length} store${g.stores.length === 1 ? "" : "s"}${g.doName ? " · Director " + esc(g.doName) : ""}`, g.stores)}</tr>`; if (o) g.stores.sort(sorter).forEach(s => h += row(s)); });
    else list.slice().sort(sorter).forEach(s => h += row(s));
    if (list.length > 1) h += `<tr class="tot">${sub("All shown stores", "", list)}</tr>`;
    h += `</tbody></table></div>`;
    if (ui.sort !== "dm") h += `<p style="margin-top:8px;"><button class="btn xs" data-sort="dm">Group by District Manager again</button></p>`;
    return h;
  }
  function detailHTML(s) {
    const emps = Object.values(s.emps).sort((a, b) => ROLES.findIndex(r => r.key === a.role) - ROLES.findIndex(r => r.key === b.role) || b.hours - a.hours);
    const lastWk = weekStart(ui.to);
    let h = `<aside class="ldetail"><div class="dh"><div><div class="ttl">${esc(s.info.name)}</div><div class="muted" style="font-size:.78rem;">District Manager: <b>${esc(s.info.dmName)}</b>${s.info.doName ? " · Director: " + esc(s.info.doName) : ""}</div></div>
      <div style="margin-left:auto;display:flex;gap:6px;">${s.info.node ? `<button class="btn xs" onclick="setTab('people');setFocus(${jsq(s.info.node.id)})">People &amp; certs</button>` : ""}<button class="x" data-close-detail aria-label="Close">×</button></div></div>`;
    h += `<div class="mini"><div><div class="l">Hours</div><div class="v">${nf0.format(s.hours)}</div></div><div><div class="l">OT hrs</div><div class="v">${h1(s.otHours)}</div></div><div><div class="l">Est. cost</div><div class="v">${usd0.format(s.cost)}</div></div>
      <div><div class="l">Headcount</div><div class="v">${s.hc}</div></div><div><div class="l">OT %</div><div class="v"><span class="pill ${otClass(s.otPct)}">${nf1.format(s.otPct)}%</span></div></div><div><div class="l">Punch fixes</div><div class="v">${s.adj}</div></div></div>`;
    h += `<div class="sect">Hours by day</div>${dayChart(s.days, "labChartStore", 460)}`;
    h += `<div class="sect">People (${emps.length}) <span style="text-transform:none;letter-spacing:0;font-weight:600;">· “This wk” = hours in the week of ${dayLabel(lastWk, true)}</span></div>`;
    const pay = typeof canSeePay === "function" && canSeePay();
    h += `<div class="tbl-wrap"><table class="t"><thead><tr><th class="l">Name</th>${pay ? "<th>Rate</th>" : ""}<th>Hours</th><th>OT</th><th>This wk</th>${pay ? "<th>Cost</th>" : ""}</tr></thead><tbody>`;
    emps.forEach(e => {
      const wk = e.weeks[lastWk] || 0;
      h += `<tr><td class="l"><span class="roledot" style="background:${ROLE[e.role].color}"></span>${esc(e.name)} <span class="snum">${esc(ROLE[e.role].label)}</span>${e.adj ? ` <span class="pill na" title="Punches with an adjustment (missed punch, admin edit)">${e.adj} fix${e.adj === 1 ? "" : "es"}</span>` : ""}</td>
        ${pay ? `<td>${e.salaried ? (e.salary ? `<span title="${usd0.format(e.salary)} a year">salary</span>` : `<span class="muted" title="No salary on file in the HR report">salary</span>`) : usd2.format(e.rate)}</td>` : ""}<td>${h1(e.hours)}</td><td>${e.ot ? `<b>${h1(e.ot)}</b>` : `<span class="muted">–</span>`}</td>
        <td>${wk > OT_THRESHOLD ? `<span class="pill bad">${h1(wk)}</span>` : wk >= OT_THRESHOLD - 4 ? `<span class="pill warn">${h1(wk)}</span>` : h1(wk)}</td>${pay ? `<td>${e.salaried && !e.salary ? `<span class="muted">–</span>` : usd0.format(e.cost)}</td>` : ""}</tr>`;
    });
    return h + `</tbody></table></div></aside>`;
  }

  /* ---------- wiring ---------- */
  window.renderLabor = renderLabor;
  window.addEventListener("leadmi-tree", () => { window.LM_TREE_READY = true; buildStores(); rebuildIndexes(); invalidate(); renderLabor(); window.dispatchEvent(new CustomEvent("leadmi-data")); });
  function init() {
    $("labImpDrop").addEventListener("click", () => $("labImpInput").click());
    $("labImpInput").addEventListener("change", e => takeFiles([...e.target.files]));
    const dz = $("labImpDrop");
    dz.addEventListener("dragover", e => { e.preventDefault(); dz.classList.add("over"); });
    dz.addEventListener("dragleave", () => dz.classList.remove("over"));
    dz.addEventListener("drop", e => { e.preventDefault(); dz.classList.remove("over"); takeFiles([...e.dataTransfer.files]); });
    $("labImpApply").addEventListener("click", applyImport);
    LMUploads.importer("labor", { name: "labor import", modal: "labImpModal", list: "labImpList", open: openLaborImport, take: takeFiles, reads: isLabor });
    const rerange = async () => { await ensureRange(); cache = null; renderLabor(); window.dispatchEvent(new CustomEvent("leadmi-data")); };
    const av = () => LM.available || LM.range || {};
    $("labFrom").addEventListener("change", e => { ui.from = e.target.value || av().from || ""; if (ui.to < ui.from) ui.to = ui.from; rerange(); });
    $("labTo").addEventListener("change", e => { ui.to = e.target.value || av().to || ""; if (ui.from > ui.to) ui.from = ui.to; rerange(); });
    $("labAll").addEventListener("click", () => { const a = LM.available; if (a) { const p = periodOf(a.to); ui.from = p.from; ui.to = p.to; rerange(); } });
    const step = dir => { const list = payPeriods(); let i = list.findIndex(p => p.from === ui.from && p.to === ui.to); if (i < 0) i = list.findIndex(p => p.from <= ui.from && p.to >= ui.from); const t = list[i - dir]; if (t) { ui.from = t.from; ui.to = t.to; rerange(); } };
    $("labPrev").addEventListener("click", () => step(-1)); $("labNext").addEventListener("click", () => step(1));
    $("labPeriod").addEventListener("change", e => { const [f, t] = e.target.value.split("_"); if (f && t) { ui.from = f; ui.to = t; rerange(); } });
    $("labDm").addEventListener("change", e => { ui.dm = e.target.value; renderLabor(); });
    $("labQ").addEventListener("input", e => { ui.q = e.target.value.trim(); renderLabor(); });
    $("labBody").addEventListener("click", e => {
      const th = e.target.closest("[data-sort]");
      if (th) { const k = th.dataset.sort; if (ui.sort === k) ui.dir *= -1; else { ui.sort = k; ui.dir = (k === "name" || k === "dm") ? 1 : -1; } renderLabor(); return; }
      if (e.target.closest("[data-close-detail]")) { ui.sel = null; renderLabor(); return; }
      const dk = e.target.closest("[data-dmk]"); if (dk) { const k = dk.dataset.dmk; ui.open.has(k) ? ui.open.delete(k) : ui.open.add(k); renderLabor(); return; }
      if (e.target.closest("[data-evshow]")) { ui.showEv = !ui.showEv; renderLabor(); return; }
      if (e.target.closest("[data-chkshow]")) { ui.showChk = !ui.showChk; renderLabor(); return; }
      const fo = e.target.closest("[data-fold]"); if (fo) { if (fo.dataset.fold === "all") getCache().list.forEach(s => ui.open.add(s.info.dmId || s.info.dmName)); else ui.open.clear(); renderLabor(); return; }
      const ps = e.target.closest("[data-pstat]"); if (ps) { setPersonStatus(ps.dataset.eid, ps.dataset.pstat); return; }
      const tr = e.target.closest("tr.st");
      if (tr) { ui.sel = ui.sel === tr.dataset.store ? null : tr.dataset.store; renderLabor(); }
    });
    $("labImpList").addEventListener("toggle", hrWide, true);
    $("labImpList").addEventListener("click", e => { const t = e.target.closest("[data-hrtick]"); if (!t) return; e.preventDefault(); const strong = t.dataset.hrtick === "strong"; document.querySelectorAll("#labImpList .hr-link").forEach(b => b.checked = strong && b.dataset.strong === "1"); });
    $("labBody").addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-dmk]")) { e.preventDefault(); e.target.click(); } });
    loadData();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
