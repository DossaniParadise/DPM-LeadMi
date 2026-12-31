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
  // Stores that are in FindMi but never in LeadMi, by number or by name. api/leadmi-login.js has the same list.
  const GONE = ["nvs", "nashville", "nashvillestore"], gone = s => GONE.includes(nameKey(s));
  const isCStore = r => /^(cstore|carwash)$/.test(String(r.division || "").trim()) && !gone(r.storeNumber) && !gone(r.storeName);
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
  // A store as CStorePro names it ("PQS #05 - Hope", "Scarborough Travel Stop") -> its code, "" when it isn't a C-store of ours, or null when it's in GONE, so files skip it without a word
  const finder = B => name => {   // B: book(), so a background reader can look names up without FindMi
    if (gone(name)) return null;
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
     Manager where there's no Director, and any one store can have its own: { FindMi id or store code: hours per weekday, Sunday first; [] is around the clock }.
     Whoever isn't in that list gets USUAL, how every C-store runs: 10 hours a day Monday to Friday, 5 on Saturday, Sunday off. Coverage plans follow it too (csplan.js). */
  const USUAL = [0, 10, 10, 10, 10, 10, 5];
  const mgrBook = () => { try { return (typeof config !== "undefined" && config && config.cstoreMgrHours) || {}; } catch (e) { return {}; } };
  const leadId = r => r.doIds[0] || r.dmIds[0] || "";
  const hoursFor = id => { const B = mgrBook(), h = id && id in B ? B[id] : USUAL; return Array.isArray(h) && h.length === 7 ? h.map(x => +x || 0) : null; };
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
  // what everyone at a store may read: never the hourly rate (r), salary (y) or home ZIP (z)
  // pay: the copy for that store's admins, Director and District Manager, with r and y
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
  /* Who's at a store, for Bench Plan's boxes: { id, name, job, row }. A store nobody in the HR report is at lists FindMi's managers.
     id names their Bench Plan notes (bench/{id}): the store's code and their name, because the copies Directors and District Managers read have no
     employee number. Two people with one name at the same store are told apart by who came first. */
  const slug = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const csId = (code, name) => `cs_${code}_${slug(name)}`;
  function roster(code) {
    const L = people(code), r = ROWS.find(x => x.code === code) || { managers: [] }, seen = {};
    const rows = L.length ? L : r.managers.map(m => ({ f: m.name, l: "", d: { GM: "General Manager", AGM: "Assistant General Manager" }[String(m.title).toUpperCase()] || "" })).filter(m => m.d);
    return rows.slice().sort((a, b) => String(a.n || a.h || "").localeCompare(String(b.n || b.h || ""))).map(row => {
      const name = `${row.f} ${row.l}`.trim(), id = csId(code, name), k = seen[id] = (seen[id] || 0) + 1;
      return { id: k > 1 ? `${id}-${k}` : id, name: nice(name), job: jobOf(row), row };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  // Notes to carry along when someone changes C-store: gone from the old store's list, and at exactly one other store that has none for them.
  function moves(docs) {
    const at = {}; ROWS.forEach(r => people(r.code).forEach(p => { const k = slug(`${p.f} ${p.l}`); (at[k] = at[k] || new Set()).add(r.code); }));
    return Object.keys(docs || {}).map(id => { const m = /^cs_([^_]+)_(.+)$/.exec(id), to = m && at[m[2]] ? [...at[m[2]]] : []; return to.length === 1 && to[0] !== m[1] && !docs[csId(to[0], m[2])] ? { from: id, to: csId(to[0], m[2]), code: to[0] } : null; }).filter(Boolean);
  }
  const nice = s => root.cleanName ? root.cleanName(s) : String(s || "").trim();

  /* ---------- what the cards say ---------- */
  const count = L => L.length ? plural(L.length, "person").replace("persons", "people") : "";
  const jobLine = L => jobsIn(L).map(x => plural(x.list.length, { "General Manager": "GM", "Assistant General Manager": "AGM" }[x.job] || x.job.toLowerCase())).join(" · ");
  const none = `<span class="pill na" tabindex="0" data-tip="Goals and hours for C-stores aren't in LeadMi yet.">No data yet</span>`;
  const mgrs = r => r.managers.slice().sort((a, b) => /^gm$/i.test(b.title) - /^gm$/i.test(a.title)).map(m => esc(`${m.title ? m.title + " " : ""}${nice(m.name)}`)).join("<br>");
  const rowOf = n => ROWS.find(r => r.code === n.stores[0].num) || { managers: [] };
  // the Traffic tab says traffic, every other tab says people
  const sales = () => { try { return typeof currentTab !== "undefined" && currentTab === "home" && root.LMCSales ? root.LMCSales : null; } catch (e) { return null; } };
  const codes = n => n.stores.filter(s => s.cs).map(s => s.num);
  function card(n, open) {
    if (sales()) return sales().slot("card", codes(n));
    if (covering()) return row(root.LMShiftLead.hoursPill(n.stores.filter(s => s.cs)));
    const L = [].concat(...n.stores.map(s => people(s.num))), who = n.kind === "store" ? mgrs(rowOf(n)) : "";
    const one = n.kind === "store", num = n.stores[0].num, b = one ? storeRows(num) : badges(n, open);   // the opened store has the details
    return `${one ? `<div class="sub org-who">${who}</div>` : ""}${b ? row(b) : ""}<div class="foot"><span>${L.length ? `<span class="tmtip" tabindex="0" data-tip="${esc(jobLine(L) + ".\nFrom the HR report.")}">${count(L)}</span>` : b ? "" : none}</span><span>${b || !L.length ? "" : none}</span></div>`;
  }
  // a store's lines, in the order of its District Manager's card
  function storeRows(num) {
    const D = root.LMDmCard, see = !!(root.LMClock && root.LMClock.canSee()), S = onBench() ? root.LeadMiStaffing.csLines(num) : null; if (!D) return "";
    return D.lines([S && see && ["Manager punches", S.out], see && ["Team punches", root.LMHabits ? root.LMHabits.bare(num) : ""], ["Turnover", root.LMOrg.bare(turn(num), "Turnover ")], ["Shifts", leads("line", num)], ["Hours", root.LMCsPlan ? root.LMCsPlan.hrsPill(num) : ""], S && ["Promote", S.promo]].filter(Boolean)) + (S ? S.more : "");
  }
  const turn = code => root.LMTurnover ? root.LMTurnover.cs(code) : "";   // people who left, from punches (turnover.js)
  const leads = (f, ...a) => root.LMShiftLead ? root.LMShiftLead[f](...a) : "";   // shifts with no manager (shiftlead.js)
  const autoStore = code => root.LMAuto ? root.LMAuto.csStore(code) : "";   // most of the hours look auto-filled (autofill.js)
  const openStore = code => root.LMTurnover ? root.LMTurnover.openPill(code) : "";   // punches with no clock-in or clock-out (turnover.js)
  // C-stores together, on a District Manager's, a Director's or the company's card (dmcard.js)
  const badges = (n, open) => root.LMDmCard ? cardRows(n, open) : "";
  function cardRows(n, open) {
    const c = n.kind === "dm" && onBench() ? root.LeadMiStaffing.csCounts(codes(n)) : {}, R = root.LMDmCard.shared(n);
    if (onBench()) R.out = root.LeadMiStaffing.csOut(n);   // on Bench Plan, like Burger King's
    return root.LMDmCard.html(R, [c.risk, c.ready, c.promo], open);
  }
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
  /* An opened store: Bench Plan's own panel, role boxes and person cards (staffing.js, csSheet), so the two kinds of store look and
     work alike. The coverage plan sits on the left and the people on the right, so neither is far down the page (stacked on a phone, plan first). No goals, open seats or hours until C-stores have rules of their own. */
  function panel(n) {
    if (root.LMGm && root.LMGm.on()) { const ids = new Map(roster(n.num).map(x => [x.row, x.id])); return root.LMGm.page(rowOf(n), jobsIn(people(n.num)), n.num, p => ids.get(p)); }   // a GM gets one short page (gmview.js)
    const stepped = root.LMSalesWhen && root.LMSalesWhen.week();   // the next 7 days don't belong above another week
    if (sales()) { const r = rowOf(n); return `<div class="org-ph"><span class="kind store">Store</span><span class="ttl">${esc(r.name)}</span><span class="sub">${esc(r.dm || "No District Manager")}</span></div><div data-whenrow></div>${root.LMCForecast && !stepped ? root.LMCForecast.slot(n.num) : ""}${sales().slot("panel", [n.num])}`; }
    const r = rowOf(n), SF = root.LeadMiStaffing; if (!SF) return "";
    SF.css(); const S = SF.csSheet(n.num);
    const src = "People, jobs and time with the company come from the HR report.";
    return `<div class="stf-panel accent">
      <div class="stf-sec stf-head"><div class="stf-bar"><div class="grow"><h3>${esc(r.name)}</h3><div class="stf-note">${r.dm ? "District Manager: " + esc(r.dm) : "No District Manager"}<span class="itip" tabindex="0" role="img" aria-label="${src}" data-tip="${src}">i</span>${r.address ? " · " + esc(r.address) : ""}</div></div></div>
        ${root.LMOrg.lines([["Coverage", [root.LMCsPlan ? root.LMCsPlan.badge(n.num) : '<span class="org-act info" style="background:var(--surface)">Goals and hours: not set up yet</span>']],
          ["People", [S.actions]],
          ["Shifts", [leads("pill", n.num, true)]],
          ["Turnover", [root.LMOrg.bare(turn(n.num), "Turnover ")]],
          ["Team punches", [root.LMOrg.bare(root.LMHabits ? root.LMHabits.pill(n.num, true) : "", "Team punches: "), openStore(n.num), autoStore(n.num)]]])}</div>
      ${root.LMCsPlan ? `<div class="cs-split"><div class="cs-plan">${root.LMCsPlan.slot(n.num)}</div><div class="cs-people">${S.board}</div></div>` : S.board}${onBench() && root.LeadMiStaffing && root.LeadMiStaffing.csCover ? root.LeadMiStaffing.csCover(n.num) : ""}${root.LMHabits ? root.LMHabits.panel(n.num) : ""}</div>`;
  }
  root.LMCStore = { book, finder, oldNames: olds, mgrBook, mgrHours, mgrUsual: () => USUAL.slice(), mgrLeads, all: () => ROWS.slice().sort((a, b) => a.name.localeCompare(b.name)), build, rows, key, known: () => ROWS.length > 0, copies, payOf, people, roster, moves, card, note, panel, codeOf, codeByName, isCStore, byEmail: e => ROWS.find(r => r.email && r.email === String(e || "").trim().toLowerCase()) || null, find: code => ROWS.find(r => r.code === code) || null };   // find("PQS05"): its FindMi storeNumber and ll, for nearby stores
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMCStore;
})(typeof window !== "undefined" ? window : globalThis);
