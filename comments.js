/* LeadMi: comments on people, Burger Kings and C-stores alike. On Bench Plan they are on a person's card; a C-store GM opens
   someone on Your team (gmview.js). GMs, District Managers and Directors read every comment at their own stores, the ones about themselves
   included, and add them on anyone there but themselves, without being editors.
   One document per comment, signed: comments/{id} { eid, store, name, gm, text, by (email), byName, at, updatedAt }. gm: it's about the store's GM.
   Removing one leaves an empty { gone: true }. eid is the person's id on Bench Plan. firestore.rules enforces the store and the signature. */
(function (root) {
  "use strict";
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const session = () => { try { return typeof SESSION !== "undefined" ? SESSION : null; } catch (e) { return null; } };
  const real = () => { try { return typeof REAL_SESSION !== "undefined" ? REAL_SESSION : null; } catch (e) { return null; } };
  const editor = () => { try { return !!unlocked; } catch (e) { return false; } };
  const email = () => { try { if (CLAIMS && CLAIMS.lmEmail) return CLAIMS.lmEmail; } catch (e) {} return (session() || {}).email || ""; };
  const WRITERS = ["manager", "coach", "director"];
  let docs = null, by = {}, stop = null, key = null, failed = false;
  const drafts = {}, open = new Set();   // kept through a redraw

  /* ---------- who ---------- */
  // p: { eid, name, store, gm: is this the store's GM }. S: whose view (an admin's "View as" shows what that person sees)
  function writes(p, S, ed) {
    if (!S || S._sim) return false;
    if (S.role === "manager") return !p.gm;   // a store's login is its GM
    const same = root.LeadMiStaffing && root.LeadMiStaffing.samePerson;
    return WRITERS.includes(S.role) ? !(same && p.name && same(p.name, S.name)) : !!ed;
  }

  /* ---------- reading ---------- */
  function start() {
    if (!root.FS || !FS.db || !root.FSync || !root.LeadMiReadScope) return;
    const sc = root.LeadMiReadScope(), role = (real() || session() || {}).role, k = sc === undefined ? "none" : role + ":" + (sc ? sc.join(",") : "all");
    if (k === key) return;
    key = k; if (stop) stop(); stop = null; docs = null; by = {}; failed = false;
    if (sc === undefined) return;
    const spec = sc ? { field: "store", values: sc } : null;
    if (sc) FSync.keepOnly("comments", spec);   // drop what someone else left on this computer
    stop = FSync.watch("comments", d => { docs = d; index(); }, e => { console.warn("comments", e); failed = true; changed(); }, spec);
  }
  function index() {
    by = {};
    Object.entries(docs).forEach(([id, d]) => { if (!d.gone) (by[d.eid] = by[d.eid] || []).push(Object.assign({ id }, d)); });
    Object.values(by).forEach(L => L.sort((a, b) => b.at - a.at));
    changed(); queueTidy();
  }
  // The one comment box Bench Plan had before, until an admin's browser has moved it here (tidy)
  const oldOne = eid => { const d = root.LMBench ? root.LMBench.docs()[eid] : null, t = d ? String(d.comments || "").trim() : ""; return t ? [{ text: t, at: 0 }] : []; };
  const list = p => (by[p.eid] || []).concat(oldOne(p.eid));
  const last = p => (list(p)[0] || {}).text || "";

  /* ---------- on screen ---------- */
  const when = t => t ? new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
  function items(p) {
    const L = list(p), S = session(), mine = x => x.id && !S._sim && (x.by === email() || editor());
    if (!L.length) return `<div class="cm-none">${failed ? "Couldn't load comments. Reload to try again." : "No comments yet."}</div>`;
    return L.map(x => `<div class="note">${esc(x.text)}<div class="by">${esc([x.byName || "Earlier comment", when(x.at)].filter(Boolean).join(" · "))}${mine(x) ? `<button type="button" data-cmdel="${esc(x.id)}">Delete</button>` : ""}</div></div>`).join("");
  }
  function box(p) {
    return `<div class="cm" data-cm="${esc(p.eid)}" data-store="${esc(p.store)}" data-name="${esc(p.name)}"${p.gm ? " data-gm" : ""}>${writes(p, session(), editor()) ? `<div class="note-add"><textarea maxlength="4000" aria-label="Comment on ${esc(p.name)}" placeholder="Add a comment">${esc(drafts[p.eid] || "")}</textarea><button type="button" class="btn xs primary" data-cmadd>Add comment</button></div>` : ""}<div data-cmlist>${items(p)}</div></div>`;
  }
  const many = p => { const n = list(p).length; return n ? `${n} comment${n === 1 ? "" : "s"}` : writes(p, session(), editor()) ? "Add a comment" : "No comments"; };
  // a name on a list that opens to the comments
  function fold(p, html) {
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
      await FS.setDoc(FS.doc(FS.db, "comments", at + "_" + Math.random().toString(36).slice(2, 8)),
        { eid: p.eid, store: p.store, name: p.name, gm: !!p.gm, text: text.slice(0, 4000), by: email(), byName: (S.role === "manager" ? "GM, " : "") + S.name, at, updatedAt: at });
      delete drafts[p.eid]; ta.value = ""; ta.blur();
    } catch (e) { alert("Couldn't save: " + e.message); }
    btn.disabled = false;
  }
  async function remove(id) {
    const x = Object.values(by).flat().find(c => c.id === id); if (!x || !confirm("Delete this comment?")) return;
    try { await FS.setDoc(FS.doc(FS.db, "comments", id), { gone: true, text: "", updatedAt: Date.now() }, { merge: true }); } catch (e) { alert("Couldn't delete: " + e.message); }
  }

  /* ---------- keeping them in the right place ----------
     An all-stores admin's browser moves the old comment boxes here, and follows people to their new store. */
  // who: eid -> { store, gm }. old: bench docs. rename: a C-store person's id after changing store, or "". -> [{ id, doc, moved, bench }]
  function plan(who, comments, old, rename) {
    const jobs = [];
    Object.entries(old).forEach(([eid, d]) => { const t = String((d && d.comments) || "").trim(), w = who[eid]; if (t && w) jobs.push({ id: `${eid}_${d.at || 0}`, bench: eid, doc: { eid, store: w.store, name: d.name || "", gm: w.gm, text: t, by: "", byName: "", at: 0 } }); });
    comments.forEach(c => {
      const { id, ...doc } = c, eid = who[c.eid] ? c.eid : rename(c.eid), w = who[eid];
      if (w && w.store !== c.store) jobs.push({ id, moved: true, doc: Object.assign(doc, { eid, store: w.store }) });
    });
    return jobs;
  }
  let timer = 0, busy = false;
  function queueTidy() { clearTimeout(timer); timer = setTimeout(() => tidy().catch(e => console.warn("comments", e)), 1500); }
  async function tidy() {
    const LM = root.LM, B = root.LMBench, C = root.LMCStore;
    const ready = !busy && typeof isAllAdmin === "function" && isAllAdmin() && !real() && typeof tree !== "undefined" && tree && LM && !LM.loadError && Object.keys(LM.people || {}).length && (LM.hrRows || []).length && B && B.loaded() && C && docs;
    if (!ready) return;
    const who = {}, all = Object.values(by).flat(), old = B.docs();
    if (!all.length && !Object.values(old).some(d => d && d.comments)) return;
    root.LeadMiStaffing.benchModel(LM).stores.forEach(s => s.people.forEach(p => { who[p.eid] = who[p.eid] || { store: s.num, gm: s.gm.includes(p) }; }));
    C.all().forEach(r => C.roster(r.code).forEach(x => { who[x.id] = { store: r.code, gm: x.job === "General Manager" }; }));
    const jobs = plan(who, all, old, eid => (C.moves({ [eid]: 1 })[0] || {}).to || ""); if (!jobs.length) return;
    busy = true;
    try {
      const now = Date.now();
      for (let i = 0; i < jobs.length; i += 200) {
        const b = FS.writeBatch(FS.db);
        jobs.slice(i, i + 200).forEach(j => {
          b.set(FS.doc(FS.db, "comments", j.id), Object.assign({}, j.doc, { updatedAt: now }));
          if (j.bench) b.set(FS.doc(FS.db, "bench", j.bench), { comments: FS.deleteField(), updatedAt: now }, { merge: true });
        });
        await b.commit();
      }
      if (jobs.some(j => j.moved)) await FSync.markMoved("comments");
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
  root.LMComments = { writes, plan, list, last, box, fold };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMComments;
})(typeof window !== "undefined" ? window : globalThis);
