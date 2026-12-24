/* LeadMi: C-stores in the same tree as the Burger Kings. Car washes count as C-stores.
   Which stores are C-stores, and who their Director and District Manager are, comes from FindMi, like every other store.
   Their people and jobs come from the HR report (Settings → Uploads), because they have no RTI punches.
   C-stores stay out of storeIndex and LM.stores, so none of BK's goals, averages, forecasts or totals count them.
   Until C-store formulas are set, their cards show who works there and say "No data yet" for everything else.
   A C-store goes by a code (PQS05, STS, PCW01): C-stores and car washes are both numbered from 1. api/leadmi-login.js makes the same codes. */
(function (root) {
  "use strict";
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const vals = o => Object.values(o || {}).filter(Boolean);
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const isCStore = r => /^(cstore|carwash)$/.test(String(r.division || "").trim());
  function codeOf(r) {
    const name = String(r.storeName || ""), raw = String(r.storeNumber || "").replace(/[^a-z0-9]/gi, "").toUpperCase(), d = raw.replace(/\D/g, "").replace(/^0+/, "");
    if (/quick\s*stop/i.test(name) && d) return "PQS" + d.padStart(2, "0");
    if (/paradise\s*car\s*wash/i.test(name) && d) return "PCW" + d.padStart(2, "0");
    return /^[A-Z]{3}\d*$/.test(raw) ? raw : "";
  }
  function coachIds(r) {
    const a = r.assignedAreaCoachIds;
    return (a && typeof a === "object" ? Object.values(a) : r.assignedAreaCoachId ? [r.assignedAreaCoachId] : []).filter(Boolean);
  }
  const nameKey = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");   // "Paradise Quick Stop #05" = "Paradise Quick Stop 05"

  /* ---------- the stores ---------- */
  let ROWS = [], known = [], byName = {}, stamp = 0;
  function build(M) {
    const coaches = (M && M.areaCoaches) || {}, dirs = (M && M.directors) || {};
    ROWS = []; byName = {}; stamp++;
    vals(M && M.restaurants).filter(isCStore).forEach(r => {
      const code = codeOf(r); if (!code) { console.warn("C-store with no usable number in FindMi", r.storeName); return; }
      const dms = coachIds(r).filter(id => coaches[id]), doOf = id => (dirs[(coaches[id] || {}).assignedDirectorId] ? coaches[id].assignedDirectorId : "");
      const own = dirs[r.assignedDirectorId] ? r.assignedDirectorId : "", doId = (dms[0] && doOf(dms[0])) || own;
      const row = { code, email: String(r.email || "").trim().toLowerCase(), storeNumber: String(r.storeNumber || ""), ll: +r.latitude && +r.longitude ? [+r.latitude, +r.longitude] : null, name: String(r.storeName || "").replace(/\s+/g, " ").trim() || code, address: r.address || "", dmIds: dms, doIds: [...new Set(dms.map(doOf).concat(own).filter(Boolean))],
        dm: dms[0] ? coaches[dms[0]].name : "", do: doId ? dirs[doId].name : "",
        managers: (Array.isArray(r.managers) ? r.managers : []).filter(m => m && String(m.name || "").trim()).map(m => ({ name: m.name, title: m.title || "" })) };
      ROWS.push(row); byName[nameKey(row.name)] = code;
    });
    known = ROWS.map(r => r.code);
    return ROWS;
  }
  // A store as CStorePro names it ("PQS #05 - Hope", "Scarborough Travel Stop") -> its code, or "" when it isn't a C-store of ours
  const finder = B => name => {   // B: book(), so a background reader can look names up without FindMi
    const m = String(name || "").match(/^\s*PQS\s*#?\s*0*(\d+)\b/i), code = m ? "PQS" + m[1].padStart(2, "0") : B.byName[nameKey(name)] || "";
    return B.codes.includes(code) ? code : "";
  };
  // Names a store had before, from Settings → Stores. OLD is what's there until someone saves that list.
  const OLD = { "7-Eleven 39309 White Settlement": "PQS14" };
  const olds = () => { try { return (typeof config !== "undefined" && config && config.cstoreNames) || OLD; } catch (e) { return OLD; } };
  const book = () => ({ codes: known, byName: Object.assign(Object.fromEntries(Object.entries(olds()).map(([n, c]) => [nameKey(n), c])), byName) }), codeByName = name => finder(book())(name);
  // Who may see a C-store: the office and all-stores admins, C-store admins, its own Director and District Manager, and its GM (the store's own login)
  function canSee(r, S) {
    if (!S) return false;
    if (S.scope === "all") return true;
    if (S.role === "admin") return S.adminScope === "cstore";
    if (S.role === "manager") return !!S.stores && S.stores.has(r.code);
    const id = String(S.refId || "").replace(/^fm_/, "");
    return S.role === "director" ? r.doIds.includes(id) : S.role === "coach" ? r.dmIds.includes(id) : false;
  }
  const now = () => { try { return typeof SESSION !== "undefined" ? SESSION : null; } catch (e) { return null; } };
  const real = () => { try { return typeof REAL_SESSION !== "undefined" ? REAL_SESSION : null; } catch (e) { return null; } };
  // S: someone else's session (View as). Whoever is viewed as, an admin never sees more than their own stores.
  function rows(S) { const s = S || now(), me = real() || now() || s; return ROWS.filter(r => canSee(r, s) && canSee(r, me)); }
  const key = () => { const S = now(), R = real(); return [stamp, S ? S.email + "/" + S.role + "/" + (S.refId || "") : "", R ? R.email : ""].join("~"); };

  /* Manager hours, from Settings → Stores: stores where a manager works set hours instead of being on around the clock. Per Director, or per District
     Manager where there's no Director, and any one store can have its own: { FindMi id or store code: hours per weekday, Sunday first; [] is around the clock }. SET is what's there until someone saves that list. */
  const SET = { "-OtoOWO2EWnAg4xK2AYx": [0, 10, 10, 10, 10, 10, 5] };
  const mgrBook = () => { try { return (typeof config !== "undefined" && config && config.cstoreMgrHours) || SET; } catch (e) { return SET; } };
  const leadId = r => r.doIds[0] || r.dmIds[0] || "", hoursFor = id => { const h = id ? mgrBook()[id] : null; return Array.isArray(h) && h.length === 7 ? h.map(x => +x || 0) : null; };
  const mgrHours = code => { const r = ROWS.find(x => x.code === code); return r ? hoursFor(code in mgrBook() ? code : leadId(r)) : null; };
  function mgrLeads() {   // the rows in Settings
    const by = {}; ROWS.forEach(r => { const id = leadId(r); if (id) (by[id] = by[id] || { id, name: r.do || r.dm, stores: [], hours: hoursFor(id) }).stores.push({ code: r.code, name: r.name, own: r.code in mgrBook(), hours: mgrHours(r.code) }); });
    Object.values(by).forEach(x => x.stores.sort((a, b) => a.name.localeCompare(b.name)));
    return Object.values(by).sort((a, b) => a.name.localeCompare(b.name));
  }

  /* ---------- their people ---------- */
  const JOBS = ["General Manager", "Assistant General Manager", "Shift Manager", "Team Member"];
  // HR report rows by C-store code. Someone listed above store level (a District Manager on a store's payroll) isn't on its team.
  function group(hr) {
    const out = {};
    (hr || []).forEach(r => { const c = byName[nameKey(r.s)]; if (c && !/above store|district|area coach|director/i.test(r.d || "")) (out[c] = out[c] || []).push(r); });
    return out;
  }
  /* Pay on a person's card, for both divisions (staffing.js uses it too). r: hourly rate, y: annual salary. C-stores get both from the HR report;
     BK's hourly rates come from RTI payroll. canSeePay (index.html) says who sees it. The rows other people read (copies, below) don't have it. */
  const seesPay = () => { try { return typeof canSeePay === "function" && canSeePay(); } catch (e) { return false; } };
  const payOf = r => !seesPay() ? "" : r.r > 0 ? `<span>$${(+r.r).toFixed(2)}</span>` : r.y > 0 ? `<span class="tmtip" tabindex="0" data-tip="$${Math.round(r.y).toLocaleString("en-US")} a year">salary</span>` : "";
  // what a store's Director and District Manager may read: never the hourly rate (r), salary (y) or home ZIP (z)
  // pay: the copy for that store's admins, with r and y
  function copies(hr, pay) {
    const g = group(hr); Object.keys(g).forEach(c => { g[c] = g[c].map(r => Object.assign({ l: r.l, f: r.f, d: r.d || "", h: r.h || "", n: r.n || "" }, pay && r.r ? { r: r.r } : {}, pay && r.y ? { y: r.y } : {})); }); return g;
  }
  let memo = {};
  function people(code) {
    const LM = root.LM || {}, hr = LM.hrRows || [];
    if (memo.hr !== hr || memo.c !== LM.csCopies || memo.stamp !== stamp) memo = { hr, c: LM.csCopies, stamp, by: hr.length ? group(hr) : Object.fromEntries((LM.csCopies || []).map(d => [d.store, d.rows || []])) };
    return memo.by[code] || [];
  }
  const jobOf = r => JOBS.find(j => j.toLowerCase() === String(r.d || "").toLowerCase()) || r.d || "Other";
  const jobsIn = L => JOBS.concat([...new Set(L.map(jobOf))].filter(j => !JOBS.includes(j)).sort()).map(j => ({ job: j, list: L.filter(r => jobOf(r) === j) })).filter(x => x.list.length);
  const nice = s => root.cleanName ? root.cleanName(s) : String(s || "").trim();

  /* ---------- what the cards say ---------- */
  const count = L => L.length ? plural(L.length, "person").replace("persons", "people") : "";
  const jobLine = L => jobsIn(L).map(x => plural(x.list.length, { "General Manager": "GM", "Assistant General Manager": "AGM" }[x.job] || x.job.toLowerCase())).join(" · ");
  const none = `<span class="pill na" tabindex="0" data-tip="Goals and hours for C-stores aren't in LeadMi yet.">No data yet</span>`;
  const mgrs = r => r.managers.slice().sort((a, b) => /^gm$/i.test(b.title) - /^gm$/i.test(a.title)).map(m => esc(`${m.title ? m.title + " " : ""}${nice(m.name)}`)).join("<br>");
  const rowOf = n => ROWS.find(r => r.code === n.stores[0].num) || { managers: [] };
  // the Sales tab says sales, every other tab says people
  const sales = () => { try { return typeof currentTab !== "undefined" && currentTab === "home" && root.LMCSales ? root.LMCSales : null; } catch (e) { return null; } };
  const codes = n => n.stores.filter(s => s.cs).map(s => s.num);
  function card(n, open) {
    if (sales()) return sales().slot("card", codes(n));
    if (covering()) return row(root.LMShiftLead.hoursPill(n.stores.filter(s => s.cs)));
    const L = [].concat(...n.stores.map(s => people(s.num))), who = n.kind === "store" ? mgrs(rowOf(n)) : "";
    const one = n.kind === "store", num = n.stores[0].num, b = one ? turn(num) + (root.LMHabits ? root.LMHabits.pill(num) : "") + leads("pill", num) : badges(n, open);   // the opened store has the details
    return `${who ? `<div class="sub">${who}</div>` : ""}${b ? row(b) : ""}<div class="foot"><span>${L.length ? `<span class="tmtip" tabindex="0" data-tip="${esc(jobLine(L) + ".\nFrom the HR report.")}">${count(L)}</span>` : b ? "" : none}</span><span>${b || !L.length ? "" : none}</span></div>`;
  }
  const turn = code => root.LMTurnover ? root.LMTurnover.cs(code) : "";   // people who left, from punches (turnover.js)
  const leads = (f, ...a) => root.LMShiftLead ? root.LMShiftLead[f](...a) : "";   // shifts with no manager (shiftlead.js)
  const autoStore = code => root.LMAuto ? root.LMAuto.csStore(code) : "";   // most of the hours look auto-filled (autofill.js)
  const openStore = code => root.LMTurnover ? root.LMTurnover.openPill(code) : "";   // punches with no clock-in or clock-out (turnover.js)
  // A District Manager's C-stores together: turnover, clock-ins, and stores with experience on one shift. A Director's or the company's card says how the District Managers are doing (leaders.js).
  const T = () => root.LMTurnover, badges = (n, open) => n.kind !== "dm" ? (root.LMLeaders ? root.LMLeaders.rows(n, null, open) : "") : root.LMDmCard ? root.LMDmCard.html(root.LMDmCard.shared(n, T() ? T().shift : () => null), [], open) : "";
  const onBench = () => { try { return currentTab === "staffing"; } catch (e) { return false; } };
  const row = b => /class="dmc/.test(b) ? b : `<div class="sub" style="display:flex;flex-wrap:wrap;gap:4px">${b}</div>`;
  const covering = () => onBench() && !!(root.LMShiftLead && root.LeadMiStaffing && root.LeadMiStaffing.onCoverage && root.LeadMiStaffing.onCoverage());   // Bench Plan is showing Coverage
  // the line under BK's numbers on a card that has both
  function note(n, open) {
    const cs = n.stores.filter(s => s.cs), L = [].concat(...cs.map(s => people(s.num)));
    if (covering()) return `<div class="foot"><span>${plural(cs.length, "C-store")}, not in the numbers above</span></div>${row(root.LMShiftLead.hoursPill(cs))}`;
    const up = n.kind !== "dm" && onBench();   // Bench Plan's own badges there already count the C-stores' District Managers
    const b = sales() || up ? "" : badges(Object.assign({}, n, { stores: cs }), open);
    return `<div class="foot"><span>${plural(cs.length, "C-store")}, not in ${up ? "the shift manager count" : "the numbers above"}${L.length ? ` · ${count(L)}` : ""}</span><span>${sales() || up || b ? "" : none}</span></div>${b ? row(b) : ""}${sales() ? sales().slot("card", codes(n)) : ""}`;
  }
  /* An opened store: Bench Plan's own panel, role boxes and person cards (the stf- classes in staffing.js), so the two kinds of
     store look alike. No goals, open seats, hours or promotion hints until C-stores have rules of their own, and nothing to drag or edit. */
  const BOXES = [["gm", "General Manager"], ["agm", "Assistant General Manager"], ["shift", "Shift Managers", "Shift Manager"], ["tm", "Team Members", "Team Member"]];
  function tenure(iso) {   // worded like Bench Plan's cards
    const t = iso ? new Date(iso + "T00:00:00") : null; if (!t || isNaN(t)) return "";
    const mo = Math.max(0, (Date.now() - t) / (864e5 * 30.44));
    return mo < 1 ? "new" : mo >= 12 ? (mo / 12).toFixed(1) + " years" : plural(+mo.toFixed(0), "month");
  }
  function panel(n) {
<<<<<<< HEAD
    if (root.LMGm && root.LMGm.on()) return root.LMGm.page(rowOf(n), jobsIn(people(n.num)));   // a GM gets one short page (gmview.js)
    if (sales()) { const r = rowOf(n); return `<div class="org-ph"><span class="kind store">Store</span><span class="ttl">${esc(r.name)}</span><span class="sub">${esc(r.dm || "No District Manager")}</span></div>${root.LMCForecast ? root.LMCForecast.slot(n.num) : ""}${sales().slot("panel", [n.num])}`; }
=======
    const stepped = root.LMSalesWhen && root.LMSalesWhen.week();   // the next 7 days don't belong above another week
    if (sales()) { const r = rowOf(n); return `<div class="org-ph"><span class="kind store">Store</span><span class="ttl">${esc(r.name)}</span><span class="sub">${esc(r.dm || "No District Manager")}</span></div><div data-whenrow></div>${root.LMCForecast && !stepped ? root.LMCForecast.slot(n.num) : ""}${sales().slot("panel", [n.num])}`; }
>>>>>>> origin/main
    const r = rowOf(n), L = people(n.num), byJob = jobsIn(L);
    if (root.LeadMiStaffing && root.LeadMiStaffing.css) root.LeadMiStaffing.css();
    const tile = (name, sub, pill, pay) => `<div class="stf-tile"><div class="nm"><span>${esc(nice(name))}</span></div><div class="sub">${sub ? `<span>${esc(sub)}</span>` : ""}${pay || ""}${pill || ""}</div></div>`;
    const fm = t => L.length ? [] : r.managers.filter(m => m.title.toUpperCase() === t).map(m => tile(m.name, ""));   // nobody in the HR report: FindMi's managers
    const box = (k, title, job) => { const x = byJob.find(b => b.job === job);
      const T = x ? x.list.slice().sort((a, b) => String(a.f).localeCompare(b.f) || String(a.l).localeCompare(b.l)).map(p => tile(p.f + " " + p.l, tenure(p.n), (root.LMAuto ? root.LMAuto.csPill(n.num, p.l, p.f) : "") + (root.LMHabits ? root.LMHabits.csPerson(n.num, p.l, p.f) : ""), payOf(p))) : fm(k.toUpperCase());
      return `<section class="stf-bk ${k}"><header><span class="n">${esc(title)}</span><span class="c">${T.length}</span></header><div class="stf-tiles">${T.join("") || '<div class="stf-seat">Nobody here yet</div>'}</div></section>`; };
    const src = "People, jobs and time with the company come from the HR report.";
    return `<div class="stf-panel accent">
      <div class="stf-sec stf-head"><div class="stf-bar"><div class="grow"><h3>${esc(r.name)} ${turn(n.num)} ${root.LMHabits ? root.LMHabits.pill(n.num, true) : ""} ${leads("pill", n.num, true)} ${autoStore(n.num)} ${openStore(n.num)} ${root.LMShift ? root.LMShift.csPill(n.num) : ""}</h3><div class="stf-note">${r.dm ? "District Manager: " + esc(r.dm) : "No District Manager"}<span class="itip" tabindex="0" role="img" aria-label="${src}" data-tip="${src}">i</span>${r.address ? " · " + esc(r.address) : ""}</div></div></div>
        <div class="org-acts"><span class="org-act info" style="background:var(--surface)">Goals and hours: not set up yet</span></div></div>
      <div class="stf-board cs-board">${BOXES.map(([k, title, job]) => box(k, title, job || title)).join("")}${byJob.filter(x => !JOBS.includes(x.job)).map(x => box("other", x.job, x.job)).join("")}</div>${onBench() && root.LeadMiStaffing && root.LeadMiStaffing.csCover ? root.LeadMiStaffing.csCover(n.num) : ""}${root.LMHabits ? root.LMHabits.panel(n.num) : ""}</div>`;
  }
  root.LMCStore = { book, finder, oldNames: olds, mgrBook, mgrHours, mgrLeads, all: () => ROWS.slice().sort((a, b) => a.name.localeCompare(b.name)), build, rows, key, known: () => ROWS.length > 0, copies, payOf, people, card, note, panel, codeOf, codeByName, isCStore, byEmail: e => ROWS.find(r => r.email && r.email === String(e || "").trim().toLowerCase()) || null, find: code => ROWS.find(r => r.code === code) || null };   // find("PQS05"): its FindMi storeNumber and ll, for nearby stores
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMCStore;
})(typeof window !== "undefined" ? window : globalThis);
