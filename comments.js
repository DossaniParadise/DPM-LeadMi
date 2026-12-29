/* LeadMi: comments on people, Burger Kings and C-stores alike. On Bench Plan they are on a person's card; a C-store GM opens
   someone on Your team (gmview.js). GMs, District Managers and Directors read and add them at their own stores without being editors, and only
   on people below them: nobody sees a comment about themself, their own level or anyone above. Admins and the office see all of them.
   One document per comment, signed: { eid, store, name, text, by (email), byName, at, updatedAt }, in a collection for each level (COLS).
   Removing one leaves an empty { gone: true }. eid is the person's id on Bench Plan. firestore.rules enforces the level, the store and the signature. */
(function (root) {
  "use strict";
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const session = () => { try { return typeof SESSION !== "undefined" ? SESSION : null; } catch (e) { return null; } };
  const real = () => { try { return typeof REAL_SESSION !== "undefined" ? REAL_SESSION : null; } catch (e) { return null; } };
  const editor = () => { try { return !!unlocked; } catch (e) { return false; } };
  const email = () => { try { if (CLAIMS && CLAIMS.lmEmail) return CLAIMS.lmEmail; } catch (e) {} return (session() || {}).email || ""; };
  // Who a comment is about, lowest first: the store's team (AGMs included), its GM, a District Manager, a Director. RANK: a role reads every level under its own.
  const COLS = ["comments", "comments_gm", "comments_dm", "comments_do"], RANK = { manager: 1, coach: 2, director: 3 };
  let docs = {}, by = {}, stops = [], key = null, failed = false;
  const drafts = {}, open = new Set();   // kept through a redraw

  /* ---------- who ---------- */
  // p: { eid, name, store, gm: in the GM box }. FindMi's Directors and District Managers count as that wherever they work, and so does the GM it lists for a C-store.
  function level(p) {
    const norm = root.LeadMiStaffing && root.LeadMiStaffing.normName, me = norm && p.name ? norm(p.name) : "", M = root.findmi || {}, cs = root.LMCStore && root.LMCStore.find(p.store);
    const among = L => !!me && Object.values(L || {}).some(x => x && x.name && norm(x.name) === me);   // the whole name: many people share a last name
    return among(M.directors) ? 3 : among(M.areaCoaches) ? 2 : p.gm || among(((cs && cs.managers) || []).filter(m => /^(gm|general manager)$/i.test(String(m.title).trim()))) ? 1 : 0;
  }
  // S: whose view (an admin's "View as" shows what that person sees)
  const sees = (p, S) => !!S && (!RANK[S.role] || level(p) < RANK[S.role]);
  const writes = (p, S, ed) => sees(p, S) && !S._sim && (!!RANK[S.role] || !!ed);

  /* ---------- reading ---------- */
  function start() {
    if (!root.FS || !FS.db || !root.FSync || !root.LeadMiReadScope) return;
    const sc = root.LeadMiReadScope(), role = (real() || session() || {}).role, k = sc === undefined ? "none" : role + ":" + (sc ? sc.join(",") : "all");
    if (k === key) return;
    key = k; stops.forEach(f => f()); stops = []; docs = {}; by = {}; failed = false;
    if (sc === undefined) return;
    COLS.forEach((col, lvl) => {
      const may = !RANK[role] || lvl < RANK[role], spec = sc ? { field: "store", values: may ? sc : [] } : null;
      if (sc) FSync.keepOnly(col, spec);   // drop what someone else left on this computer
      if (may) stops.push(FSync.watch(col, d => { docs[col] = d; index(); }, e => { console.warn(col, e); failed = true; changed(); }, spec));
    });
  }
  function index() {
    by = {};
    COLS.forEach(col => Object.entries(docs[col] || {}).forEach(([id, d]) => { if (!d.gone) (by[d.eid] = by[d.eid] || []).push(Object.assign({ id, col }, d)); }));
    Object.values(by).forEach(L => L.sort((a, b) => b.at - a.at));
    changed(); queueTidy();
  }
  // The one comment box Bench Plan had before, until an admin's browser has moved it here (tidy)
  const oldOne = eid => { const d = root.LMBench ? root.LMBench.docs()[eid] : null, t = d ? String(d.comments || "").trim() : ""; return t ? [{ text: t, at: 0 }] : []; };
  const list = p => sees(p, session()) ? (by[p.eid] || []).concat(oldOne(p.eid)) : [];
  const last = p => (list(p)[0] || {}).text || "";

  /* ---------- on screen ---------- */
  const when = t => t ? new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
  function items(p) {
    const L = list(p), S = session(), mine = x => x.id && !S._sim && (x.by === email() || editor());
    if (!L.length) return `<div class="cm-none">${failed ? "Couldn't load comments. Reload to try again." : "No comments yet."}</div>`;
    return L.map(x => `<div class="note">${esc(x.text)}<div class="by">${esc([x.byName || "Earlier comment", when(x.at)].filter(Boolean).join(" · "))}${mine(x) ? `<button type="button" data-cmdel="${esc(x.id)}">Delete</button>` : ""}</div></div>`).join("");
  }
  function box(p) {
    if (!sees(p, session())) return "";
    return `<div class="cm" data-cm="${esc(p.eid)}" data-store="${esc(p.store)}" data-name="${esc(p.name)}"${p.gm ? " data-gm" : ""}>${writes(p, session(), editor()) ? `<div class="note-add"><textarea maxlength="4000" aria-label="Comment on ${esc(p.name)}" placeholder="Add a comment">${esc(drafts[p.eid] || "")}</textarea><button type="button" class="btn xs primary" data-cmadd>Add comment</button></div>` : ""}<div data-cmlist>${items(p)}</div></div>`;
  }
  const many = p => { const n = list(p).length; return n ? `${n} comment${n === 1 ? "" : "s"}` : writes(p, session(), editor()) ? "Add a comment" : "No comments"; };
  // a name on a list that opens to the comments
  function fold(p, html) {
    if (!sees(p, session())) return html;
    return `<details class="cm-fold" data-cmfold="${esc(p.eid)}"${open.has(p.eid) ? " open" : ""}><summary>${html}<span class="cm-n">${many(p)}</span></summary>${box(p)}</details>`;
  }
  const personOf = el => ({ eid: el.dataset.cm, store: el.dataset.store, name: el.dataset.name, gm: "gm" in el.dataset });
  function changed() {
    if (!root.document) return;
    document.querySelectorAll("[data-cm]").forEach(el => { const p = personOf(el), f = el.closest("[data-cmfold]"); el.querySelector("[data-cmlist]").innerHTML = items(p); if (f) f.querySelector(".cm-n").textContent = many(p); });
    root.dispatchEvent(new Event("leadmi-comments"));   // Bench Plan shows the newest on each card
  }

  /* ---------- writing ---------- */
  async function add(el) {
    const p = personOf(el), S = session(), ta = el.querySelector("textarea"), text = ta.value.trim(); if (!text || !writes(p, S, editor())) return;
    const btn = el.querySelector("[data-cmadd]"), at = Date.now(); btn.disabled = true;
    try {
      await FS.setDoc(FS.doc(FS.db, COLS[level(p)], at + "_" + Math.random().toString(36).slice(2, 8)),
        { eid: p.eid, store: p.store, name: p.name, text: text.slice(0, 4000), by: email(), byName: (S.role === "manager" ? "GM, " : "") + S.name, at, updatedAt: at });
      delete drafts[p.eid]; ta.value = ""; ta.blur();
    } catch (e) { alert("Couldn't save: " + e.message); }
    btn.disabled = false;
  }
  async function remove(id) {
    const x = Object.values(by).flat().find(c => c.id === id); if (!x || !confirm("Delete this comment?")) return;
    try { await FS.setDoc(FS.doc(FS.db, x.col, id), { gone: true, text: "", updatedAt: Date.now() }, { merge: true }); } catch (e) { alert("Couldn't delete: " + e.message); }
  }

  /* ---------- keeping them in the right place ----------
     An all-stores admin's browser moves the old comment boxes here, and follows people to their new store and up when they're promoted.
     Comments about someone who steps down stay with the level they were written for. */
  // who: eid -> { store, name, gm }. old: bench docs. rename: a C-store person's id after changing store, or "". -> [{ id, col, doc, from, moved, bench }]
  function plan(who, comments, old, rename) {
    const jobs = [];
    Object.entries(old).forEach(([eid, d]) => { const t = String((d && d.comments) || "").trim(), w = who[eid]; if (t && w) jobs.push({ id: `${eid}_${d.at || 0}`, col: COLS[level(w)], bench: eid, doc: { eid, store: w.store, name: d.name || "", text: t, by: "", byName: "", at: 0 } }); });
    comments.forEach(c => {
      const { id, col: from, gm, ...doc } = c, eid = who[c.eid] ? c.eid : rename(c.eid), w = who[eid] || { store: c.store };   // gm: how v188 marked a GM's, all in "comments"
      const col = COLS[Math.max(COLS.indexOf(from), gm ? 1 : 0, level(w))], moved = w.store !== c.store;
      if (moved || col !== from) jobs.push({ id, col, from, moved, doc: Object.assign(doc, { eid: eid || c.eid, store: w.store }) });
    });
    return jobs;
  }
  let timer = 0, busy = false;
  function queueTidy() { clearTimeout(timer); timer = setTimeout(() => tidy().catch(e => console.warn("comments", e)), 1500); }
  async function tidy() {
    const LM = root.LM, B = root.LMBench, C = root.LMCStore;
    const ready = !busy && typeof isAllAdmin === "function" && isAllAdmin() && !real() && typeof tree !== "undefined" && tree && LM && !LM.loadError && Object.keys(LM.people || {}).length && (LM.hrRows || []).length && B && B.loaded() && C && COLS.every(c => docs[c]);
    if (!ready) return;
    const who = {}, all = Object.values(by).flat(), old = B.docs();
    if (!all.length && !Object.values(old).some(d => d && d.comments)) return;
    root.LeadMiStaffing.benchModel(LM).stores.forEach(s => s.people.forEach(p => { who[p.eid] = who[p.eid] || { store: s.num, name: p.name, gm: s.gm.includes(p) }; }));
    C.all().forEach(r => C.roster(r.code).forEach(x => { who[x.id] = { store: r.code, name: x.name, gm: x.job === "General Manager" }; }));
    const jobs = plan(who, all, old, eid => (C.moves({ [eid]: 1 })[0] || {}).to || ""); if (!jobs.length) return;
    busy = true;
    try {
      const now = Date.now();
      for (let i = 0; i < jobs.length; i += 200) {
        const b = FS.writeBatch(FS.db);
        jobs.slice(i, i + 200).forEach(j => {
          b.set(FS.doc(FS.db, j.col, j.id), Object.assign({}, j.doc, { updatedAt: now }));
          if (j.from && j.from !== j.col) b.delete(FS.doc(FS.db, j.from, j.id));
          if (j.bench) b.set(FS.doc(FS.db, "bench", j.bench), { comments: FS.deleteField(), updatedAt: now }, { merge: true });
        });
        await b.commit();
      }
      for (const c of COLS) {
        const left = jobs.filter(j => j.from === c && j.col !== c).map(j => j.id); if (left.length) await FSync.markDeleted(c, left);
        if (jobs.some(j => j.moved && j.col === c)) await FSync.markMoved(c);
      }
    } finally { busy = false; }
  }

  if (root.document) {
    const s = document.createElement("style"); s.id = "cmCss";
    s.textContent = `.cm{white-space:normal}.cm .note-add{display:grid;gap:6px;justify-items:end}.cm textarea{box-sizing:border-box}.cm-none,.cm-n{color:var(--muted);font-size:.8rem}.cm-none{padding:6px 0}.cm-fold{flex:1 1 100%;min-width:0}.gmv .cm-fold summary{display:flex;flex-wrap:wrap;justify-content:space-between;gap:0 14px;padding:0;font-weight:400}.cm-fold .cm-n{flex:1 1 100%;color:var(--navy);text-decoration:underline}.cm-fold .cm{padding:8px 0}`;
    document.head.appendChild(s);
    document.addEventListener("mousedown", e => { if (e.target.closest("[data-cmadd]")) e.preventDefault(); });   // leaving the box redraws the page, which would swallow the click
    document.addEventListener("click", e => { const a = e.target.closest("[data-cmadd]"), d = e.target.closest("[data-cmdel]"); if (a) add(a.closest("[data-cm]")); else if (d) remove(d.dataset.cmdel); });
    document.addEventListener("input", e => { const el = e.target.closest("[data-cm]"); if (el) drafts[el.dataset.cm] = e.target.value; });
    document.addEventListener("toggle", e => { const k = e.target.dataset && e.target.dataset.cmfold; if (k) e.target.open ? open.add(k) : open.delete(k); }, true);
    root.addEventListener("leadmi-scope", start); start();
    ["leadmi-data", "leadmi-bench"].forEach(ev => root.addEventListener(ev, queueTidy));
  }
  root.LMComments = { sees, writes, plan, list, last, box, fold };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMComments;
})(typeof window !== "undefined" ? window : globalThis);
