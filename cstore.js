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
  let ROWS = [], byName = {}, stamp = 0;
  function build(M) {
    const coaches = (M && M.areaCoaches) || {}, dirs = (M && M.directors) || {};
    ROWS = []; byName = {}; stamp++;
    vals(M && M.restaurants).filter(isCStore).forEach(r => {
      const code = codeOf(r); if (!code) { console.warn("C-store with no usable number in FindMi", r.storeName); return; }
      const dms = coachIds(r).filter(id => coaches[id]), doOf = id => (dirs[(coaches[id] || {}).assignedDirectorId] ? coaches[id].assignedDirectorId : "");
      const own = dirs[r.assignedDirectorId] ? r.assignedDirectorId : "", doId = (dms[0] && doOf(dms[0])) || own;
      const row = { code, name: String(r.storeName || "").replace(/\s+/g, " ").trim() || code, address: r.address || "", dmIds: dms, doIds: [...new Set(dms.map(doOf).concat(own).filter(Boolean))],
        dm: dms[0] ? coaches[dms[0]].name : "", do: doId ? dirs[doId].name : "",
        managers: (Array.isArray(r.managers) ? r.managers : []).filter(m => m && String(m.name || "").trim()).map(m => ({ name: m.name, title: m.title || "" })) };
      ROWS.push(row); byName[nameKey(row.name)] = code;
    });
    return ROWS;
  }
  // Who may see a C-store: the office and all-stores admins, C-store admins, and its own Director and District Manager
  function canSee(r, S) {
    if (!S) return false;
    if (S.scope === "all") return true;
    if (S.role === "admin") return S.adminScope === "cstore";
    const id = String(S.refId || "").replace(/^fm_/, "");
    return S.role === "director" ? r.doIds.includes(id) : S.role === "coach" ? r.dmIds.includes(id) : false;
  }
  const now = () => { try { return typeof SESSION !== "undefined" ? SESSION : null; } catch (e) { return null; } };
  const real = () => { try { return typeof REAL_SESSION !== "undefined" ? REAL_SESSION : null; } catch (e) { return null; } };
  // S: someone else's session (View as). Whoever is viewed as, an admin never sees more than their own stores.
  function rows(S) { const s = S || now(), me = real() || now() || s; return ROWS.filter(r => canSee(r, s) && canSee(r, me)); }
  const key = () => { const S = now(), R = real(); return [stamp, S ? S.email + "/" + S.role + "/" + (S.refId || "") : "", R ? R.email : ""].join("~"); };

  /* ---------- their people ---------- */
  const JOBS = ["General Manager", "Assistant General Manager", "Shift Manager", "Team Member"];
  // HR report rows by C-store code. Someone listed above store level (a District Manager on a store's payroll) isn't on its team.
  function group(hr) {
    const out = {};
    (hr || []).forEach(r => { const c = byName[nameKey(r.s)]; if (c && !/above store|district|area coach|director/i.test(r.d || "")) (out[c] = out[c] || []).push(r); });
    return out;
  }
  // what a store's Director and District Manager may read: never the salary (y) or home ZIP (z)
  function copies(hr) {
    const g = group(hr); Object.keys(g).forEach(c => { g[c] = g[c].map(r => ({ l: r.l, f: r.f, d: r.d || "", h: r.h || "", n: r.n || "" })); }); return g;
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
  const none = `<span class="pill na" tabindex="0" data-tip="Goals, hours and sales for C-stores aren't in LeadMi yet.">No data yet</span>`;
  const mgrs = r => r.managers.slice().sort((a, b) => /^gm$/i.test(b.title) - /^gm$/i.test(a.title)).map(m => esc(`${m.title ? m.title + " " : ""}${nice(m.name)}`)).join("<br>");
  const rowOf = n => ROWS.find(r => r.code === n.stores[0].num) || { managers: [] };
  function card(n) {
    const L = [].concat(...n.stores.map(s => people(s.num))), who = n.kind === "store" ? mgrs(rowOf(n)) : "";
    return `${who ? `<div class="sub">${who}</div>` : ""}<div class="foot"><span>${L.length ? `<span class="tmtip" tabindex="0" data-tip="${esc(jobLine(L) + ".\nFrom the HR report.")}">${count(L)}</span>` : ""}</span><span>${none}</span></div>`;
  }
  // the line under BK's numbers on a card that has both
  function note(n) {
    const cs = n.stores.filter(s => s.cs), L = [].concat(...cs.map(s => people(s.num)));
    return `<div class="foot"><span>${plural(cs.length, "C-store")}, not in the numbers above${L.length ? ` · ${count(L)}` : ""}</span><span>${none}</span></div>`;
  }
  function panel(n) {
    const r = rowOf(n), L = people(n.num), yrs = x => root.LMHR && x.n ? root.LMHR.label(x.n) : "";
    return `<div class="org-ph"><span class="kind store">Store</span><span class="ttl">${esc(r.name)}</span><span class="sub">${esc(r.dm || "No District Manager")}</span></div>
      <div class="sub" style="margin:6px 0;">${esc(r.address || "")}</div>
      <div class="org-acts"><span class="org-act info">Goals, hours and sales: no data yet</span></div>
      ${L.length ? `<div class="cs-ppl">${jobsIn(L).map(x => `<div><h4>${esc(x.job)} (${x.list.length})</h4>${x.list.slice().sort((a, b) => String(a.l).localeCompare(b.l)).map(p => `<div class="r"><b>${esc(nice(p.f + " " + p.l))}</b><span>${esc(yrs(p))}</span></div>`).join("")}</div>`).join("")}</div><div class="sub" style="margin-top:8px;">People, jobs and time with the company come from the HR report.</div>`
        : `<div class="sub" style="margin-top:8px;">${r.managers.length ? mgrs(r) + "<br>" : ""}Nobody in the HR report is listed at this store.</div>`}`;
  }
  root.LMCStore = { build, rows, key, known: () => ROWS.length > 0, copies, people, card, note, panel, codeOf, isCStore };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMCStore;
})(typeof window !== "undefined" ? window : globalThis);
