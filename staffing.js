/* ============================================================
   LeadMi · Bench Plan
   One sheet per store, shaped like the stores' own bench plans:
   store, AUV weekly, hourly target and variance; then
   GM / Point Person (1 slot), AGM / Second Point Person (2),
   Shift Managers (8), Team Members (30), each person with
   date of hire, pay rate, date of last merit increase, code,
   comments and mentor. High potential is a tag on a person,
   O (opener) / C (closer) are tags on shift managers.
   Plus a district page listing each store's gaps.

   Mount:  window.renderStaffing(container, window.LM)
   Reads:  LM.stores {num: {num, name, dmName, doName}}  (FindMi stores, already scoped)
           LM.findmi (raw FindMi; GM/AGM names for "Start from the roster")
           LM.punches (optional; names for "Start from the roster")
   Saves:  Firestore "bench" via window.FS
           store_<num>  {fmStore, auv, tShift, tTeam, tHipo, reviewedBy, reviewedAt, by, at}
           p_<id>       {fmStore, section, name, hired, rate, merit, code, comments, mentor, hipo, open, close, order, by, at}
   ============================================================ */
(function (global) {
  "use strict";

  const SECTIONS = [
    { key: "gm", label: "GM / Point Person", slots: 1 },
    { key: "agm", label: "AGM / Second Point Person", slots: 2 },
    { key: "shift", label: "Shift Managers", slots: 8 },
    { key: "tm", label: "Team Members", slots: 30 },
  ];
  const CODES = ["R", "R1", "R2", "MIT", "N", "M", "AR"];
  const CODE_LABEL = { R: "Ready to be promoted now", R1: "Ready within 1 month", R2: "Ready in 2–3 months", MIT: "Manager in training", N: "New employee", M: "Meets requirements", AR: "At risk" };
  const CODE_PILL = { R: "ok", R1: "ok", R2: "info", MIT: "train", N: "na", M: "na", AR: "bad" };
  const LOCAL = "leadmi.benchdocs.v2";   // only used when Firestore isn't connected

  /* ---------- helpers ---------- */
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const digits = s => (String(s ?? "").match(/\d+/g) || []).join("");
  const stripZeros = n => String(n || "").replace(/^0+(?=\d)/, "");
  const normName = s => { s = String(s || "").trim(); if (s.includes(",")) { const [l, f] = s.split(","); s = f + " " + l; } return s.toLowerCase().replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim(); };
  const samePerson = (a, b) => { const x = normName(a).split(" "), y = normName(b).split(" "); if (!x[0] || !y[0]) return false; return x[x.length - 1] === y[y.length - 1] && (x[0] === y[0] || x[0][0] === y[0][0]); };
  const titleName = s => { s = String(s || "").trim(); if (s.includes(",")) { const [l, f] = s.split(","); s = f.trim() + " " + l.trim(); } return s.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()); };
  const fmtDate = iso => { if (!iso) return ""; const d = new Date(iso + "T00:00:00"); return isNaN(d) ? iso : d.toLocaleDateString(undefined, { month: "numeric", day: "numeric", year: "2-digit" }); };
  const fmtWhen = t => t ? new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
  const money0 = v => v === "" || v == null || isNaN(+v) ? "" : "$" + Math.round(+v).toLocaleString();
  const num = v => v === "" || v == null || isNaN(+v) ? null : +v;
  const sign = n => (n > 0 ? "+" : "") + n;

  // index.html globals (classic-script lexical globals), read defensively
  const G = {
    session: () => { try { return typeof SESSION !== "undefined" ? SESSION : null; } catch (e) { return null; } },
    canEdit: () => { try { return typeof unlocked !== "undefined" ? !!unlocked : true; } catch (e) { return true; } },
    editor: () => { const S = G.session(); if (S && S.name) return S.name; try { return typeof sessionName === "function" ? sessionName() : "editor"; } catch (e) { return "editor"; } },
    canReview: () => { const S = G.session(); return G.canEdit() && (!S || ["admin", "director", "coach"].includes(S.role)); },
  };
  function inScope(n) { const S = G.session(); return !S || S.scope !== "stores" || !S.stores || S.stores.has(n); }

  /* ---------- stores (FindMi) ---------- */
  function findmiStores(findmi) {
    const out = {}, rests = (findmi && findmi.restaurants) || {}, coaches = (findmi && findmi.areaCoaches) || {};
    Object.values(rests).forEach(r => {
      const d = String(r.division || "").trim();
      if (d ? !(d === "bk" || d === "subway") : !/burger\s*king|\bbk\b|subway/i.test(r.storeName || "")) return;
      const n = stripZeros(digits(r.storeNumber) || ((String(r.storeName || "").match(/\b(\d{3,6})\b/) || [])[1] || ""));
      if (!n) return;
      let mgrs = Array.isArray(r.managers) && r.managers.length ? r.managers.slice() : [];
      if (!mgrs.length) { if ((r.storeManager || "").trim()) mgrs.push({ name: r.storeManager, title: "GM" }); if ((r.assistantManager || "").trim()) mgrs.push({ name: r.assistantManager, title: "AGM" }); }
      const ids = Array.isArray(r.assignedAreaCoachIds) ? r.assignedAreaCoachIds : r.assignedAreaCoachIds && typeof r.assignedAreaCoachIds === "object" ? Object.values(r.assignedAreaCoachIds) : r.assignedAreaCoachId ? [r.assignedAreaCoachId] : [];
      const short = String(r.storeName || "").replace(/burger\s*king|#?\s*\d{3,6}/gi, "").replace(/[-•\s]+$|^[-•\s]+/g, "").trim();
      out[n] = { num: n, name: short || "Store", managers: mgrs.filter(m => (m.name || "").trim()), dmName: ids.map(id => coaches[id] && coaches[id].name).filter(Boolean).join(", ") };
    });
    return out;
  }
  function storeList(LM) {
    const lm = (LM && LM.stores) || {}, fm = findmiStores(LM && LM.findmi);
    const src = Object.keys(lm).length ? lm : fm;
    return Object.keys(src).filter(inScope).map(n => {
      const a = lm[n] || {}, b = fm[n] || {};
      return { num: n, name: String(a.name || b.name || "Store").replace(/\s*·?\s*#\s*\d+\s*$/, "").trim(), dm: a.dmName || b.dmName || "No District Manager", managers: b.managers || a.managers || [] };
    }).sort((x, y) => x.dm.localeCompare(y.dm) || x.name.localeCompare(y.name));
  }

  /* ---------- Firestore "bench" ---------- */
  const DB = { docs: {}, loaded: false, err: "", unsub: null, local: false };
  let mount = null, pending = false;
  function rerender() {
    if (!mount) return;
    const a = document.activeElement;
    if (a && mount.container.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) { pending = true; return; }
    render(mount.container, mount.LM);
  }
  function start() {
    if (DB.unsub || DB.local) return;
    const FS = global.FS;
    if (!FS) {
      try { DB.docs = JSON.parse(localStorage.getItem(LOCAL)) || {}; } catch (e) { DB.docs = {}; }
      DB.loaded = true; DB.local = true;
      global.addEventListener("firebase-ready", () => { DB.local = false; start(); }, { once: true });
      return;
    }
    DB.unsub = FS.onSnapshot(FS.collection(FS.db, "bench"), snap => {
      const d = {}; snap.forEach(x => { d[x.id] = x.data(); }); DB.docs = d; DB.loaded = true; DB.err = ""; rerender();
    }, err => { DB.err = (err && err.message) || String(err); DB.loaded = true; rerender(); });
  }
  const stamp = () => ({ by: G.editor(), at: Date.now() });
  async function save(id, data, del) {
    const prev = DB.docs[id];
    if (del) delete DB.docs[id]; else DB.docs[id] = Object.assign({}, prev || {}, data);
    const FS = global.FS;
    if (!FS || DB.local) { try { localStorage.setItem(LOCAL, JSON.stringify(DB.docs)); } catch (e) {} return; }
    try { if (del) await FS.deleteDoc(FS.doc(FS.db, "bench", id)); else await FS.setDoc(FS.doc(FS.db, "bench", id), data, { merge: true }); }
    catch (err) {
      if (prev) DB.docs[id] = prev; else delete DB.docs[id];
      DB.err = "Couldn't save: " + ((err && err.message) || err) + (/permission/i.test(String(err && err.message)) ? " (the Firestore rules need publishing)" : "");
      rerender();
    }
  }
  const newId = () => "p_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  /* ---------- model ---------- */
  function sheetOf(store) {
    const meta = DB.docs["store_" + store.num] || {};
    const people = Object.entries(DB.docs).filter(([id, d]) => id.startsWith("p_") && d && d.fmStore === store.num).map(([id, d]) => Object.assign({ id }, d));
    const by = {}; SECTIONS.forEach(s => by[s.key] = []);
    people.forEach(p => (by[p.section] || by.tm).push(p));
    Object.values(by).forEach(l => l.sort((a, b) => (a.order || 0) - (b.order || 0) || String(a.name).localeCompare(String(b.name))));
    const tShift = num(meta.tShift), tTeam = num(meta.tTeam), tHipo = num(meta.tHipo);
    const hourly = by.shift.length + by.tm.length;
    const tHourly = tShift != null || tTeam != null ? (tShift || 0) + (tTeam || 0) : null;
    const hipo = people.filter(p => p.hipo).length;
    const ready = people.filter(p => /^(R|R1)$/.test(p.code || "")).length;
    const risk = people.filter(p => p.code === "AR").length;
    const last = people.reduce((m, p) => Math.max(m, p.at || 0), meta.at || 0);
    const lastBy = (people.find(p => p.at === last) || meta).by || "";
    return Object.assign({}, store, { meta, by, people, tShift, tTeam, tHipo, hourly, tHourly, hipo, ready, risk, last, lastBy,
      opens: by.shift.filter(p => p.open).length, closes: by.shift.filter(p => p.close).length, started: people.length > 0 || !!meta.at });
  }

  /* ---------- styles ---------- */
  const CSS = `
  .stf{display:flex;flex-direction:column;gap:12px;padding:14px 16px 28px;max-width:1300px;margin:0 auto;width:100%}
  .stf h2.stf-title{font-family:var(--font-display,serif);font-size:1rem;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--navy,#251d7f)}
  .stf .stf-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .stf .stf-bar .grow{flex:1;min-width:0}
  .stf .stf-panel{background:var(--surface,#fff);border:1px solid var(--line,#dee1e8);border-top:3px solid var(--navy,#251d7f);border-radius:10px;box-shadow:var(--shadow-sm);overflow:hidden}
  .stf .stf-panel.accent{border-top-color:var(--red,#e8091b)}
  .stf table{width:100%;border-collapse:collapse;font-size:.82rem}
  .stf th{background:var(--surface-2,#f7f8fb);text-align:left;font-size:.64rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:var(--muted,#64748b);padding:7px 8px;border-bottom:1px solid var(--line,#dee1e8);white-space:nowrap}
  .stf td{padding:6px 8px;border-bottom:1px solid var(--line,#dee1e8);vertical-align:middle}
  .stf td.n,.stf th.n{text-align:center;font-variant-numeric:tabular-nums}
  .stf tr.stf-dm td{background:var(--tint,#eef0fb);font-weight:800;color:var(--navy-800,#1b1660);font-size:.76rem}
  .stf tr.stf-row{cursor:pointer}
  .stf tr.stf-row:hover td{background:var(--surface-2,#f7f8fb)}
  .stf .stf-muted{color:var(--muted,#64748b)}
  .stf .stf-bad{color:var(--bad,#b91c1c);font-weight:800}
  .stf .stf-ok{color:var(--ok,#15803d);font-weight:800}
  .stf .stf-note{font-size:.76rem;color:var(--muted,#64748b);line-height:1.45}
  .stf .stf-empty{padding:32px 20px;text-align:center;color:var(--muted,#64748b);font-size:.85rem}
  .stf .stf-head{padding:14px 16px;border-bottom:1px solid var(--line,#dee1e8);display:flex;gap:18px;flex-wrap:wrap;align-items:flex-start}
  .stf .stf-head h3{font-size:1.15rem;font-weight:800}
  .stf .stf-kv{display:flex;flex-direction:column;gap:2px;min-width:110px}
  .stf .stf-kv .l{font-size:.62rem;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--muted,#64748b)}
  .stf .stf-kv .v{font-size:1.05rem;font-weight:800;font-variant-numeric:tabular-nums;display:flex;align-items:center;gap:5px}
  .stf .stf-kv input{width:64px;font-size:.9rem;padding:3px 6px}
  .stf .stf-kv input.w{width:96px}
  .stf .stf-sec td.sh{background:var(--tint,#eef0fb);font-weight:800;color:var(--navy-800,#1b1660);font-size:.78rem}
  .stf .stf-sec td.sh .stf-muted{font-weight:600}
  .stf input.cell,.stf select.cell{width:100%;font-size:.8rem;padding:4px 6px;border:1px solid transparent;background:transparent;border-radius:5px}
  .stf input.cell:hover,.stf select.cell:hover{border-color:var(--line-2,#cbd5e1)}
  .stf input.cell:focus,.stf select.cell:focus{border-color:var(--navy,#251d7f);background:#fff}
  .stf .tag{display:inline-flex;align-items:center;justify-content:center;min-width:24px;height:22px;padding:0 6px;border-radius:999px;border:1px solid var(--line-2,#cbd5e1);background:#fff;font-size:.68rem;font-weight:800;color:var(--muted,#64748b);cursor:default;user-select:none}
  .stf button.tag{cursor:pointer}
  .stf .tag.on.o{background:#fef3c7;border-color:#f59e0b;color:#92400e}
  .stf .tag.on.c{background:#e0e7ff;border-color:#6366f1;color:#3730a3}
  .stf .tag.on.hp{background:#fdf2f8;border-color:#ec4899;color:#9d174d}
  .stf .x{border:0;background:none;color:var(--faint,#8a93a6);font-size:1rem;line-height:1;padding:2px 4px;cursor:pointer}
  .stf .x:hover{color:var(--bad,#b91c1c)}
  .stf .stf-scroll{overflow:auto}
  .stf select.flt,.stf input.flt{font-size:.8rem;padding:6px 8px;border:1px solid var(--line-2,#cbd5e1);border-radius:7px;background:#fff;height:32px}
  .stf .legend{display:flex;gap:10px;flex-wrap:wrap;font-size:.72rem;color:var(--muted,#64748b);align-items:center}
  `;

  /* ---------- views ---------- */
  const state = { sel: "", dm: "", q: "", gapsOnly: false };

  const codePill = c => c ? `<span class="pill ${CODE_PILL[c] || "na"}" title="${esc(CODE_LABEL[c] || c)}">${esc(c)}</span>` : "";
  const vsTarget = (have, t) => t == null ? `<b>${have}</b><span class="stf-muted"> / –</span>` : `<b>${have}</b><span class="stf-muted"> / ${t}</span> <span class="${have - t < 0 ? "stf-bad" : "stf-ok"}">${sign(have - t)}</span>`;

  function gaps(s) {
    if (!s.started) return [];
    const g = [];
    if (!s.by.gm.length) g.push(["No GM", "bad"]);
    if (!s.by.agm.length) g.push(["No AGM", "warn"]);
    if (s.tShift != null && s.by.shift.length < s.tShift) g.push([`Shift ${sign(s.by.shift.length - s.tShift)}`, "warn"]);
    if (s.tTeam != null && s.by.tm.length < s.tTeam) g.push([`Team ${sign(s.by.tm.length - s.tTeam)}`, "warn"]);
    if (s.by.shift.length && !s.opens) g.push(["No opener", "info"]);
    if (s.by.shift.length && !s.closes) g.push(["No closer", "info"]);
    return g;
  }

  function districtPage(sheets) {
    let rows = state.dm ? sheets.filter(s => s.dm === state.dm) : sheets;
    if (state.q) { const q = state.q.toLowerCase(); rows = rows.filter(s => (s.name + " " + s.num + " " + s.dm).toLowerCase().includes(q)); }
    if (state.gapsOnly) rows = rows.filter(s => gaps(s).length);
    if (!rows.length) return `<div class="stf-empty">No stores match.</div>`;
    const dash = '<span class="stf-muted">–</span>';
    let h = `<div class="stf-scroll"><table><thead><tr><th>Store</th><th class="n">AUV weekly</th><th>GM</th><th class="n">AGMs</th><th class="n">Shift managers</th><th class="n">O / C</th><th class="n">Team members</th><th class="n">Hourly vs target</th><th class="n">High potential</th><th class="n">Ready</th><th class="n">At risk</th><th>Gaps</th><th>Updated</th></tr></thead><tbody>`;
    let last = null;
    rows.forEach(s => {
      if (s.dm !== last) {
        last = s.dm; const g = rows.filter(x => x.dm === s.dm), open = g.filter(x => gaps(x).length).length;
        h += `<tr class="stf-dm"><td colspan="13">District Manager: ${esc(s.dm)} <span class="stf-muted" style="font-weight:600">· ${g.length} store${g.length === 1 ? "" : "s"} · ${open} with gaps</span></td></tr>`;
      }
      const gm = s.by.gm[0], st = s.started;
      h += `<tr class="stf-row" data-num="${esc(s.num)}">
        <td><b>${esc(s.name)}</b> <span class="stf-muted">#${esc(s.num)}</span></td>
        <td class="n">${s.meta.auv ? esc(money0(s.meta.auv)) : dash}</td>
        <td>${gm ? esc(gm.name || "(no name)") : st ? '<span class="stf-bad">Open</span>' : dash}</td>
        <td class="n">${st ? s.by.agm.length : dash}</td>
        <td class="n">${st ? vsTarget(s.by.shift.length, s.tShift) : dash}</td>
        <td class="n">${st ? `${s.opens} / ${s.closes}` : dash}</td>
        <td class="n">${st ? vsTarget(s.by.tm.length, s.tTeam) : dash}</td>
        <td class="n">${st ? vsTarget(s.hourly, s.tHourly) : dash}</td>
        <td class="n">${st ? vsTarget(s.hipo, s.tHipo) : dash}</td>
        <td class="n">${st ? (s.ready || '<span class="stf-muted">0</span>') : dash}</td>
        <td class="n">${!st ? dash : s.risk ? `<span class="stf-bad">${s.risk}</span>` : '<span class="stf-muted">0</span>'}</td>
        <td>${st ? (gaps(s).map(g => `<span class="pill ${g[1]}">${esc(g[0])}</span>`).join(" ") || '<span class="pill ok">None</span>') : '<span class="pill na">Not started</span>'}</td>
        <td class="stf-muted" style="white-space:nowrap">${s.last ? esc(fmtWhen(s.last)) + (s.meta.reviewedAt ? ` <span class="pill ok" title="Reviewed by ${esc(s.meta.reviewedBy || "")}">✓ DM</span>` : "") : ""}</td></tr>`;
    });
    return h + "</tbody></table></div>";
  }

  function storeSheet(s, LM) {
    const edit = G.canEdit(), m = s.meta;
    const head = `<div class="stf-head">
      <div style="flex:1;min-width:200px"><h3>${esc(s.name)} <span class="stf-muted" style="font-weight:600">#${esc(s.num)}</span></h3>
        <div class="stf-note">District Manager: ${esc(s.dm)}${s.last ? ` · last updated ${esc(fmtWhen(s.last))}${s.lastBy ? " by " + esc(s.lastBy) : ""}` : ""}</div>
        <div class="stf-note" style="margin-top:4px">${m.reviewedAt ? `<span class="pill ok">Reviewed by ${esc(m.reviewedBy || "DM")} · ${esc(fmtWhen(m.reviewedAt))}</span>` : "Not reviewed by the District Manager yet"}
          ${G.canReview() && s.started ? ` <button class="btn xs" data-act="review">${m.reviewedAt ? "Mark reviewed again" : "Mark reviewed"}</button>` : ""}</div></div>
      <div class="stf-kv"><span class="l">AUV - Weekly</span><span class="v">${edit ? `$<input type="number" min="0" step="100" data-meta="auv" class="w" value="${m.auv == null ? "" : esc(m.auv)}" placeholder="–">` : esc(money0(m.auv) || "–")}</span></div>
      <div class="stf-kv"><span class="l">Hourly target</span><span class="v">${s.tHourly == null ? "–" : s.tHourly}</span><span class="stf-note">shift + team targets</span></div>
      <div class="stf-kv"><span class="l">Hourly variance to fill</span><span class="v">${s.tHourly == null ? "–" : `<span class="${s.hourly - s.tHourly < 0 ? "stf-bad" : "stf-ok"}">${sign(s.hourly - s.tHourly)}</span>`}</span><span class="stf-note">${s.hourly} hourly on the plan</span></div>
      <div class="stf-kv"><span class="l">High potentials</span><span class="v">${s.hipo} <span class="stf-muted" style="font-weight:600">of</span> ${edit ? `<input type="number" min="0" data-meta="tHipo" value="${s.tHipo == null ? "" : s.tHipo}" placeholder="–">` : (s.tHipo == null ? "–" : s.tHipo)}</span><span class="stf-note">people tagged HP</span></div>
      <button class="btn xs" data-act="close" style="align-self:flex-start">Back to district</button>
    </div>`;

    const cols = 10;
    const row = p => {
      const v = k => esc(p[k] ?? "");
      const tags = (p.section === "shift" ? [["open", "O", "o", "Opener"], ["close", "C", "c", "Closer"]] : []).concat(p.section === "gm" ? [] : [["hipo", "HP", "hp", "High potential"]]);
      const tagHtml = tags.map(([k, t, c, title]) => edit ? `<button class="tag ${c} ${p[k] ? "on" : ""}" data-tag="${k}" data-id="${esc(p.id)}" title="${title}">${t}</button>` : (p[k] ? `<span class="tag on ${c}" title="${title}">${t}</span>` : "")).join(" ");
      if (!edit) return `<tr><td><b>${v("name")}</b></td><td>${tagHtml}</td><td>${esc(fmtDate(p.hired))}</td><td>${v("rate")}</td><td>${esc(fmtDate(p.merit))}</td><td>${codePill(p.code)}</td><td>${v("comments")}</td><td>${v("mentor")}</td><td></td><td></td></tr>`;
      const f = (k, type, w, ph) => `<input class="cell" type="${type}" data-id="${esc(p.id)}" data-f="${k}" value="${v(k)}" ${ph ? `placeholder="${ph}"` : ""} style="${w ? "min-width:" + w : ""}">`;
      return `<tr>
        <td style="min-width:150px">${f("name", "text", "", "Name")}</td><td style="white-space:nowrap">${tagHtml}</td>
        <td>${f("hired", "date", "120px")}</td><td>${f("rate", "text", "80px", "$")}</td><td>${f("merit", "date", "120px")}</td>
        <td><select class="cell" data-id="${esc(p.id)}" data-f="code" style="min-width:70px"><option value=""></option>${CODES.map(c => `<option value="${c}" ${p.code === c ? "selected" : ""} title="${esc(CODE_LABEL[c])}">${c}</option>`).join("")}</select></td>
        <td style="min-width:160px">${f("comments", "text", "", "")}</td><td style="min-width:110px">${f("mentor", "text", "", "Mentor")}</td>
        <td><select class="cell" data-id="${esc(p.id)}" data-move title="Move to another section" style="width:78px;color:var(--muted,#64748b)"><option value="">Move…</option>${SECTIONS.filter(x => x.key !== p.section).map(x => `<option value="${x.key}">${esc(x.label)}</option>`).join("")}</select></td>
        <td><button class="x" data-del="${esc(p.id)}" title="Remove from the plan">×</button></td></tr>`;
    };
    const section = sec => {
      const list = s.by[sec.key];
      const tgt = sec.key === "shift" ? s.tShift : sec.key === "tm" ? s.tTeam : null;
      const tIn = sec.key === "shift" ? "tShift" : sec.key === "tm" ? "tTeam" : null;
      const total = `<span class="stf-muted">${list.length} of ${sec.slots} slot${sec.slots === 1 ? "" : "s"}</span>`;
      const target = tIn ? ` · Target ${edit ? `<input type="number" min="0" max="${sec.slots}" data-meta="${tIn}" value="${tgt == null ? "" : tgt}" placeholder="–" style="width:56px;font-size:.78rem;padding:2px 5px">` : (tgt == null ? "–" : tgt)} · Variance to fill ${tgt == null ? "–" : `<span class="${list.length - tgt < 0 ? "stf-bad" : "stf-ok"}">${sign(list.length - tgt)}</span>`}` : "";
      const oc = sec.key === "shift" ? ` · <span class="tag on o">O</span> ${s.opens} · <span class="tag on c">C</span> ${s.closes}` : "";
      let h = `<tr><td class="sh" colspan="${cols}">${esc(sec.label)} · ${total}${target}${oc}</td></tr>`;
      h += list.map(row).join("");
      if (!list.length) h += `<tr><td colspan="${cols}" class="${sec.key === "gm" ? "stf-bad" : "stf-muted"}">${sec.key === "gm" ? "Open" : "Nobody listed"}</td></tr>`;
      if (edit && list.length < sec.slots) h += `<tr><td colspan="${cols}"><button class="btn xs" data-add="${sec.key}">+ Add ${sec.key === "tm" ? "team member" : sec.key === "shift" ? "shift manager" : sec.key.toUpperCase()}</button></td></tr>`;
      return h;
    };
    const empty = !s.people.length;
    const roster = empty && edit ? rosterFor(s, LM) : null;
    return `<div class="stf-panel accent">${head}
      ${empty ? `<div style="padding:12px 16px;border-bottom:1px solid var(--line,#dee1e8)"><div class="stf-note">This store's bench plan is empty.${roster && roster.length ? ` <button class="btn xs primary" data-act="prefill">Start from the roster (${roster.length} people)</button> fills in names from FindMi (GM, AGM) and the latest punches (shift managers, team members). You can edit or remove anyone after.` : edit ? " Add people with the buttons below." : ""}</div></div>` : ""}
      <div class="stf-scroll"><table class="stf-sec"><thead><tr><th>Name</th><th>Tags</th><th>Date of hire</th><th>Pay rate</th><th>Last merit increase</th><th>Code</th><th>Comments</th><th>Mentor</th><th></th><th></th></tr></thead><tbody>
        ${SECTIONS.map(section).join("")}
      </tbody></table></div>
      <div class="legend" style="padding:10px 16px">${CODES.map(c => `${codePill(c)} ${esc(CODE_LABEL[c])}`).join(" · ")} · <span class="tag on o">O</span> opener · <span class="tag on c">C</span> closer · <span class="tag on hp">HP</span> high potential</div>
    </div>`;
  }

  // Names to start an empty sheet: FindMi GM/AGM, then whoever punched at the store in the last 30 days of data.
  function rosterFor(s, LM) {
    const out = [];
    (s.managers || []).forEach(m => { const t = String(m.title || "").toUpperCase(); out.push({ name: titleName(m.name), section: /AGM|ASSIST/.test(t) ? "agm" : "gm" }); });
    const P = (LM && LM.punches) || [];
    const fmOf = n => { n = stripZeros(n); try { if (typeof storeIndex !== "undefined" && storeIndex && !storeIndex[n]) { const al = stripZeros(digits(((typeof config !== "undefined" && config.storeAliases) || {})[n])); if (al && storeIndex[al]) return al; } } catch (e) {} return n; };
    const last = P.reduce((m, p) => p.date > m ? p.date : m, "");
    if (last) {
      const cut = new Date(last + "T00:00:00"); cut.setDate(cut.getDate() - 30);
      const cutIso = cut.toISOString().slice(0, 10), agg = {};
      P.forEach(p => {
        if (p.date < cutIso || fmOf(p.store) !== s.num) return;
        const a = agg[p.empId] || (agg[p.empId] = { name: titleName((p.first || "") + " " + (p.last || "")), roles: {} });
        a.roles[p.role] = (a.roles[p.role] || 0) + (+p.hours || 0);
      });
      Object.values(agg).forEach(a => {
        if (out.some(o => samePerson(o.name, a.name))) return;
        const role = Object.entries(a.roles).sort((x, y) => y[1] - x[1])[0][0];
        if (role === "Mgmt Salary" || role === "Manager") return;   // salaried not listed in FindMi: let the GM place them
        out.push({ name: a.name, section: role === "Crew" ? "tm" : "shift" });
      });
    }
    const cnt = {};
    return out.filter(o => { cnt[o.section] = (cnt[o.section] || 0) + 1; return cnt[o.section] <= SECTIONS.find(x => x.key === o.section).slots; });
  }

  function render(container, LM) {
    if (!document.getElementById("stf-css2")) { const st = document.createElement("style"); st.id = "stf-css2"; st.textContent = CSS; document.head.appendChild(st); }
    if (!mount || mount.container !== container) container.addEventListener("focusout", () => setTimeout(() => { if (pending && !container.contains(document.activeElement)) { pending = false; rerender(); } }, 0));
    mount = { container, LM }; pending = false;
    start();
    const sheets = storeList(LM).map(sheetOf);
    const dms = [...new Set(sheets.map(s => s.dm))].sort();
    if (state.dm && !dms.includes(state.dm)) state.dm = "";
    if (!state.sel && sheets.length === 1) state.sel = sheets[0].num;   // a GM sees their own store straight away
    const cur = sheets.find(s => s.num === state.sel);
    const started = sheets.filter(s => s.started).length, withGaps = sheets.filter(s => gaps(s).length).length;

    container.innerHTML = `<div class="stf">
      <div class="stf-bar"><h2 class="stf-title grow">${cur && sheets.length > 1 ? `<a href="#" data-act="back" style="color:inherit;text-decoration:none">Bench Plan</a> <span class="stf-muted" style="font-family:var(--font-sans);letter-spacing:0;text-transform:none;font-weight:600">› ${esc(cur.name)}</span>` : "Bench Plan"}</h2>
        ${!cur ? `<span class="stf-note">${started} of ${sheets.length} stores started · ${withGaps} with gaps</span>` : ""}</div>
      ${DB.err ? `<div class="stf-note" style="color:var(--bad,#b91c1c)">${esc(DB.err)}</div>` : ""}
      ${DB.local && G.session() ? `<div class="stf-note" style="color:var(--warn,#b45309)">The shared database isn't connected, so changes are only saved in this browser.</div>` : ""}
      ${cur ? storeSheet(cur, LM) : `
        <div class="stf-bar">
          ${dms.length > 1 ? `<select class="flt" data-act="dm"><option value="">All District Managers</option>${dms.map(d => `<option ${d === state.dm ? "selected" : ""}>${esc(d)}</option>`).join("")}</select>` : ""}
          <input class="flt" type="search" placeholder="Search store…" value="${esc(state.q)}" data-act="q">
          <label class="stf-note" style="display:inline-flex;gap:5px;align-items:center"><input type="checkbox" data-act="gaps" ${state.gapsOnly ? "checked" : ""}> Only stores with gaps</label>
        </div>
        <div class="stf-panel">${sheets.length ? districtPage(sheets) : `<div class="stf-empty">No stores to show yet.</div>`}</div>
        <div class="stf-note">Click a store to open its bench plan. The GM or District Manager sets each store's targets on its plan.</div>`}
    </div>`;
    if (cur && sheets.length === 1) { const b = container.querySelector('[data-act="close"]'); if (b) b.remove(); }
    bind(container, LM, cur);
  }

  function bind(el, LM, cur) {
    const on = (sel, ev, fn) => el.querySelectorAll(sel).forEach(x => x.addEventListener(ev, fn));
    on("tr.stf-row", "click", e => { state.sel = e.currentTarget.dataset.num; rerender(); window.scrollTo({ top: 0 }); });
    on('[data-act="back"]', "click", e => { e.preventDefault(); state.sel = ""; rerender(); });
    on('[data-act="close"]', "click", () => { state.sel = ""; rerender(); });
    on('[data-act="dm"]', "change", e => { state.dm = e.target.value; rerender(); });
    on('[data-act="gaps"]', "change", e => { state.gapsOnly = e.target.checked; rerender(); });
    on('[data-act="q"]', "input", e => { state.q = e.target.value; const pos = e.target.selectionStart; render(mount.container, mount.LM); const q = mount.container.querySelector('[data-act="q"]'); if (q) { q.focus(); q.setSelectionRange(pos, pos); } });
    if (!cur) return;
    const sid = "store_" + cur.num;
    on("[data-meta]", "change", e => { const k = e.target.dataset.meta, v = num(e.target.value); save(sid, { fmStore: cur.num, [k]: v == null ? null : Math.max(0, v), ...stamp() }).then(rerender); });
    on('[data-act="review"]', "click", () => save(sid, { fmStore: cur.num, reviewedBy: G.editor(), reviewedAt: Date.now() }).then(rerender));
    on("[data-f]", "change", e => { const t = e.target; save(t.dataset.id, { [t.dataset.f]: t.value.trim(), ...stamp() }).then(() => { if (t.dataset.f === "code") rerender(); }); });
    on("[data-tag]", "click", e => { const b = e.currentTarget, p = DB.docs[b.dataset.id] || {}; save(b.dataset.id, { [b.dataset.tag]: !p[b.dataset.tag], ...stamp() }).then(rerender); rerender(); });
    on("[data-move]", "change", e => { const t = e.target; if (!t.value) return; const upd = { section: t.value, order: Date.now(), ...stamp() }; if (t.value !== "shift") { upd.open = false; upd.close = false; } if (t.value === "gm") upd.hipo = false; save(t.dataset.id, upd).then(rerender); });
    on("[data-del]", "click", e => { const btn = e.currentTarget, id = btn.dataset.del, p = DB.docs[id] || {}; if (p.name && !confirmRemove(btn)) return; save(id, null, true).then(rerender); });
    on("[data-add]", "click", e => {
      const id = newId(), sec = e.currentTarget.dataset.add;
      save(id, { fmStore: cur.num, section: sec, name: "", order: Date.now(), ...stamp() }).then(() => { rerender(); setTimeout(() => { const i = mount.container.querySelector(`input[data-id="${id}"][data-f="name"]`); if (i) i.focus(); }, 30); });
      rerender();
    });
    on('[data-act="prefill"]', "click", async e => {
      e.currentTarget.disabled = true;
      const list = rosterFor(cur, LM); let i = 0;
      for (const r of list) { i++; await save(newId() + i, { fmStore: cur.num, section: r.section, name: r.name, order: i, ...stamp() }); }
      rerender();
    });
  }
  // Removing a named person takes a second click on the same × (no browser dialog)
  function confirmRemove(btn) {
    if (btn.dataset.armed) return true;
    btn.dataset.armed = "1"; btn.textContent = "Remove?"; btn.style.fontSize = ".72rem"; btn.style.color = "var(--bad,#b91c1c)";
    setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = "×"; btn.style.fontSize = ""; btn.style.color = ""; } }, 3000);
    return false;
  }

  global.renderStaffing = render;
  global.LeadMiBench = { storeList, sheetOf, gaps, findmiStores, _db: DB };
})(window);
