/* ============================================================
   LeadMi · Upload schedule (admins)
   Which files come in when, when each was last loaded, and a reminder
   banner until everything due is in.

     Every Monday   TimePunches.csv, Payroll.csv, BK Labor Variance report
                    (last week, Mon–Sun), and the C-stores' two:
                    CStorePro sales and Paycom punches
     First Monday   Hourly sales for last month
     of the month

   "Loaded through" comes from what's already saved:
     punches  LM.available.to          (labor.js)
     payroll  last LM.payrollPeriods.to (labor.js)
     variance / hourly / C-store files  config/sales_index (sales.js; window.LeadMiSalesIndex when sales.js sets it)
   Shows: a banner under the header, and Settings → Uploads.

   Any import screen takes any file LeadMi loads. Each importer signs up here
   with importer(); sort() reads the top rows of what was dropped, leaves the
   screen its own files and hands the rest to the other import.
   ============================================================ */
(function (root) {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ymd = d => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const add = (iso, n) => { const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n); return ymd(d); };
  const fmt = iso => iso ? new Date(iso + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
  const fmtS = iso => iso ? new Date(iso + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
  const isAdminNow = () => typeof root.isAllAdmin === "function" && root.isAllAdmin();

  const st = document.createElement("style");
  st.textContent = `table.upl { width: 100%; border-collapse: collapse; font-size: .8rem; }
    table.upl th { text-align: left; font-size: .64rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; color: var(--muted); padding: 6px 8px; border-bottom: 1px solid var(--line); }
    table.upl td { padding: 8px; border-bottom: 1px solid var(--line); vertical-align: middle; }
    table.upl td .sub { font-size: .7rem; color: var(--muted); }
    table.upl td:last-child { text-align: right; }
    .upl-note { margin-top: 10px; font-size: .78rem; line-height: 1.6; color: var(--ink-2); overflow-wrap: anywhere; }`;
  document.head.appendChild(st);
  let salesIdx = null, salesAsked = false;
  async function salesIndex() {
    if (root.LeadMiSalesIndex) return root.LeadMiSalesIndex;
    if (!salesAsked && root.FS && FS.db && FS.getDoc) {
      salesAsked = true;
      try { const s = await FS.getDoc(FS.doc(FS.db, "config", "sales_index")); salesIdx = s.exists() ? s.data() : {}; } catch (e) { salesIdx = null; }
    }
    return root.LeadMiSalesIndex || salesIdx;
  }

  // The week that just ended (Mon–Sun) and the month that just ended, as of today
  function periods(today) {
    const t = today || new Date(), dow = t.getDay();
    const sun = new Date(t); sun.setDate(t.getDate() - (dow === 0 ? 7 : dow));       // last completed Sunday
    const wkTo = ymd(sun), wkFrom = add(wkTo, -6);
    const firstThis = new Date(t.getFullYear(), t.getMonth(), 1), lastPrev = new Date(firstThis); lastPrev.setDate(0);
    const firstMon = new Date(firstThis); while (firstMon.getDay() !== 1) firstMon.setDate(firstMon.getDate() + 1);
    const nextFirst = new Date(t.getFullYear(), t.getMonth() + 1, 1); while (nextFirst.getDay() !== 1) nextFirst.setDate(nextFirst.getDate() + 1);
    const nextMon = new Date(t); nextMon.setDate(t.getDate() + ((8 - dow) % 7 || 7));
    return {
      week: { from: wkFrom, to: wkTo, dueOn: add(wkTo, 1), nextDue: ymd(nextMon) },
      month: { from: ymd(new Date(lastPrev.getFullYear(), lastPrev.getMonth(), 1)), to: ymd(lastPrev), dueOn: ymd(firstMon), nextDue: ymd(nextFirst), started: t >= firstMon }
    };
  }

  async function items() {
    const LM = root.LM || {}, P = periods(), SI = await salesIndex();
    const pays = LM.payrollPeriods || [];
    const list = [
      { id: "punches", label: "Time punches", file: "TimePunches.csv", every: "Every Monday", need: P.week, loaded: (LM.available || {}).to || "",
        go: "openLaborImport()", btn: "Labor import" },
      { id: "payroll", label: "Payroll", file: "Payroll.csv", every: "Every Monday", need: P.week, loaded: pays.length ? pays[pays.length - 1].to || "" : "",
        go: "openLaborImport()", btn: "Labor import" }
    ];
    if (root.openSalesImport) {
      // the Labor Variance importer lives in sales.js; listed once sales.js can read it
      if (root.LeadMiSalesIndex !== undefined || (SI && SI.variance))
        list.push({ id: "variance", label: "BK Labor Variance", file: "Labor Variance report", every: "Every Monday", need: P.week, loaded: SI && SI.variance ? SI.variance.to || "" : "",
          go: "openSalesImport()", btn: "Sales import" });
      list.push({ id: "hourly", label: "Hourly sales", file: "Hourly sales for last month", every: "First Monday of the month", need: P.month, monthly: true,
        loaded: SI && SI.hourly ? SI.hourly.to || "" : "", go: "openSalesImport()", btn: "Sales import" });
      [["cstore", "C-store sales", "Sales and Services Activity (CStorePro)"], ["cstorePunches", "C-store punches", "Time Detail Report (Paycom)"]].forEach(([id, label, file]) =>
        list.push({ id, label, file, every: "Every Monday", need: P.week, loaded: ((SI || {})[id] || {}).to || "", go: "openSalesImport()", btn: "Sales import" }));
    }
    list.forEach(x => {
      const n = x.need, through = x.monthly ? n.to : add(n.to, -1);   // a weekly file through Saturday counts
      x.done = !!x.loaded && x.loaded >= through;
      x.dueNow = !x.done && (!x.monthly || n.started);
      x.window = `${fmtS(n.from)} – ${fmtS(n.to)}`;
      x.nextDue = x.done || !x.dueNow ? (x.monthly ? (n.started ? n.nextDue : n.dueOn) : n.nextDue) : n.dueOn;
    });
    return list;
  }

  async function banner() {
    const old = $("weeklyBanner");
    const key = "leadmi-weekly-hide-" + ymd(new Date());
    if (!isAdminNow() || !(root.FS && FS.db) || localStorage.getItem(key)) { if (old) old.remove(); return; }
    const due = (await items()).filter(x => x.dueNow);
    if (!due.length) { if (old) old.remove(); return; }
    let el = $("weeklyBanner"); if (!el) { el = document.createElement("div"); el.id = "weeklyBanner"; const a = $("simBanner") || document.querySelector("header"); if (!a) return; a.after(el); }
    const groups = {}; due.forEach(x => (groups[x.go] = groups[x.go] || { btn: x.btn, files: [] }).files.push(x));
    el.innerHTML = `<span class="tag">UPLOADS DUE</span><span>${due.map(x => `<b>${esc(x.file)}</b> <span style="opacity:.8">(${esc(x.window)})</span>`).join(" · ")}</span>
      ${Object.entries(groups).map(([go, g], i) => `<button class="btn xs primary" ${i ? 'style="margin-left:0"' : ""} onclick="${go}">⬆ ${esc(g.btn)}</button>`).join("")}
      <button class="btn xs" onclick="openSettings();setPane('uploads')">Schedule</button>
      <button class="btn xs" onclick="localStorage.setItem('${key}','1');document.getElementById('weeklyBanner').remove()">Later today</button>`;
  }

  async function pane() {
    const box = $("setPaneUploads"); if (!box) return;
    if (!isAdminNow()) { box.innerHTML = `<p class="muted" style="font-size:.8rem;">Only admins upload files.</p>`; return; }
    const list = await items();
    box.innerHTML = `<div class="sect" style="margin-top:0;">Upload schedule ${root.tipHtml ? tipHtml("What to upload and when. Weekly files cover the week that just ended (Monday to Sunday); the monthly file covers last month. Admins see a reminder under the header until everything due is in.") : ""}</div>
      <div class="tbl-wrap"><table class="t upl"><thead><tr><th class="l">File</th><th class="l">When</th><th class="l">Covers</th><th class="l">Loaded through</th><th class="l">Status</th><th class="l"></th></tr></thead><tbody>
      ${list.map(x => `<tr><td class="l"><b>${esc(x.label)}</b><div class="sub">${esc(x.file)}</div></td><td class="l">${esc(x.every)}</td><td class="l">${esc(x.window)}</td>
        <td class="l">${x.loaded ? esc(fmt(x.loaded)) : '<span class="muted">nothing yet</span>'}</td>
        <td class="l">${x.done ? `<span class="pill ok">Done</span> <span class="sub">next ${esc(fmtS(x.nextDue))}</span>` : x.dueNow ? `<span class="pill bad">Due ${esc(fmtS(x.need.dueOn))}</span>` : `<span class="pill na">Next ${esc(fmtS(x.nextDue))}</span>`}</td>
        <td class="l"><button class="btn xs ${x.dueNow ? "primary" : ""}" onclick="closeModal('setModal');${x.go}">⬆ Upload</button></td></tr>`).join("")}
      ${(() => { const H = (root.LM || {}).hrFile; return `<tr><td class="l"><b>HR report</b><div class="sub">Advanced Report Writer .xlsx: start dates</div></td><td class="l">When it changes</td><td class="l">Everyone on it</td>
        <td class="l">${H && H.at ? esc(fmt(ymd(new Date(H.at)))) : '<span class="muted">nothing yet</span>'}</td><td class="l">${H ? `<span class="pill ok">Loaded</span>` : `<span class="pill na">Not loaded</span>`}</td>
        <td class="l"><button class="btn xs" onclick="closeModal('setModal');openLaborImport()">⬆ Upload</button></td></tr>`; })()}
      </tbody></table></div>`;
  }

  /* ---------- the right import for each file ---------- */
  const KNOWN = "It loads TimePunches.csv, Payroll.csv, the HR report, hourly or daily sales, the BK Labor Variance report, CStorePro's sales reports and Paycom's Time Detail Report for C-stores.";
  const IMP = {}; let waiting = null, asking = 0;   // waiting: { to, files } for the other import, once this one is applied. asking goes up when an import is opened afresh
  // A file's top rows, one list per sheet
  async function topRows(file) {
    if (!/\.xlsx?$/i.test(file.name)) return [(await file.slice(0, 65536).text()).split(/\r?\n/).slice(0, 20).map(l => l.split(",").map(x => x.replace(/^(\uFEFF?)"|"$/g, "$1")))];
    if (!(await lmLib("XLSX"))) throw new Error("the spreadsheet reader didn't load");
    const wb = XLSX.read(await file.arrayBuffer(), { type: "array", sheetRows: 20 });
    return wb.SheetNames.map(n => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: "" }));
  }
  // Which import reads this file. One nobody knows, or that can't be opened, stays where it was dropped, and that screen says what's wrong.
  async function whose(file, here) {
    if (/\.gz$/i.test(file.name)) return "sales";   // only hourly sales come compressed
    try { const top = await topRows(file), book = /\.xlsx?$/i.test(file.name); return [here].concat(Object.keys(IMP)).find(k => IMP[k].reads(top, book)) || here; }
    catch (e) { console.warn("upload peek", e); return here; }
  }
  function note(html) {
    document.querySelectorAll(".upl-note").forEach(x => x.remove());
    if (html) Object.values(IMP).forEach(m => { if ($(m.modal).classList.contains("active")) $(m.list).insertAdjacentHTML("beforebegin", `<div class="upl-note">${html}</div>`); });
  }
  const names = L => L.map(f => `<b>${esc(f.name)}</b>`).join(", ");
  /* Returns the dropped files that belong to the import they were dropped on. The rest open in the other import: right away when there's
     nothing else here, or after this one is applied. busy: this screen already has a preview, so it stays open. */
  async function sort(files, here, busy) {
    const L = [...files], me = asking, open = () => me === asking && $(IMP[here].modal).classList.contains("active");
    note("Checking what's in " + (L.length === 1 ? names(L) : L.length + " files") + "…"); await new Promise(r => setTimeout(r));
    const to = []; for (const f of L) to.push(await whose(f, here));
    if (!open()) return [];   // closed or opened afresh meanwhile
    note("");
    const mine = L.filter((f, i) => to[i] === here), other = to.find(k => k !== here); if (!other) { if (waiting) showWaiting(); return mine; }
    const moved = L.filter((f, i) => to[i] === other);
    waiting = { to: other, files: (busy && waiting ? waiting.files.filter(f => !moved.some(x => x.name === f.name)) : []).concat(moved) };
    if (mine.length || busy) showWaiting(); else next();
    return mine;
  }
  function showWaiting() {
    const W = waiting, one = W.files.length === 1;
    note(`${names(W.files)} ${one ? "goes" : "go"} in the ${IMP[W.to].name}, which opens with ${one ? "it" : "them"} after you press Apply here. <button type="button" class="btn xs" onclick="LMUploads.next()">Skip this and open ${one ? "it" : "them"} now</button>`);
  }
  // Opens the other import with the files waiting for it
  function next() {
    const W = waiting; if (!W) return;
    Object.values(IMP).forEach(m => $(m.modal).classList.remove("active"));
    IMP[W.to].open(); IMP[W.to].take(W.files);
    toast(`Opened the ${IMP[W.to].name} for ${W.files.length === 1 ? W.files[0].name : W.files.length + " files"}`);
  }
  function clear() { waiting = null; asking++; note(""); }

  function refresh() { banner(); if ($("setModal") && $("setModal").classList.contains("active")) pane(); }
  root.LMUploads = { refresh, items, pane, periods, KNOWN, importer: (k, m) => { IMP[k] = m; }, sort, next, clear };
  root.labWeeklyPrompt = refresh;   // labor.js and sales.js call this after data loads or an import
  root.addEventListener("leadmi-data", () => setTimeout(refresh, 300));
})(window);
