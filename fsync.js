/* ============================================================
   LeadMi · Firestore read saver

   Firestore's free plan allows 50,000 document reads a day. Reading whole
   collections on every page load (employees, labor_people, bench, ...)
   costs thousands of reads per visit, so a few dozen visits used it all.

   This keeps a copy of each collection in the browser (IndexedDB) and asks
   Firestore only for documents changed since the last visit, using each
   document's updatedAt (every LeadMi write sets it). A visit with nothing
   new costs about one read per collection instead of one per document.

   Deleted documents can't be found by "changed since", so code that deletes
   calls FSync.markDeleted(collection). That bumps config/sync, and every
   browser reloads that collection in full once. Copies older than 7 days
   are also reloaded in full, as a safety net.

   API
     FSync.watch(col, cb)        live: cb(docsById) now and on every change
     FSync.load(col)             one-time: Promise<docsById>
     FSync.loadWhere(col, field, values)   like load, but only docs whose field is in values
     FSync.markDeleted(col)      call after deleting docs from col
   ============================================================ */
(function (root) {
  "use strict";
  const DB = "leadmi-cache", STORE = "cols", VERSION = 1, MAX_AGE = 7 * 864e5;
  // "since" = when this browser last asked (its own clock), minus 15 minutes in case a writer's clock runs behind.
  // Anything written before that was already in the answer we got then.
  const SKEW = 15 * 6e4;
  let dbp = null;
  function idb() {
    if (dbp) return dbp;
    dbp = new Promise(res => {
      try {
        const r = indexedDB.open(DB, VERSION);
        r.onupgradeneeded = () => r.result.createObjectStore(STORE);
        r.onsuccess = () => res(r.result); r.onerror = () => res(null); r.onblocked = () => res(null);
      } catch (e) { res(null); }
    });
    return dbp;
  }
  async function get(key) { const d = await idb(); if (!d) return null; return new Promise(res => { try { const q = d.transaction(STORE).objectStore(STORE).get(key); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); } catch (e) { res(null); } }); }
  async function put(key, val) { const d = await idb(); if (!d) return; return new Promise(res => { try { const t = d.transaction(STORE, "readwrite"); t.objectStore(STORE).put(val, key); t.oncomplete = () => res(); t.onerror = () => res(); } catch (e) { res(); } }); }

  // loadWhere keeps its cache in memory for the page's life, so moving between months doesn't re-read
  // (and re-write) the whole multi-MB copy in IndexedDB each time; writes are batched a moment later.
  const mem = {}, asked = {}, saveT = {};
  async function getMem(col) { if (!(col in mem)) mem[col] = await get(col); return mem[col]; }
  function putSoon(col, c) { mem[col] = c; clearTimeout(saveT[col]); saveT[col] = setTimeout(() => put(col, c), 1500); }

  // config/sync: { reset: { employees: ms, bench: ms, ... } } — read once per page load
  let syncP = null;
  function resets() {
    if (!syncP) syncP = FS.getDoc(FS.doc(FS.db, "config", "sync")).then(s => (s.exists() && s.data().reset) || {}).catch(() => ({}));
    return syncP;
  }
  const snapDocs = snap => { const o = {}; snap.forEach(d => o[d.id] = d.data()); return o; };

  // returns {docs, since} with the cache brought up to date
  async function fresh(col, key, baseQuery) {
    const [c, r] = await Promise.all([get(key), resets()]);
    const reset = +r[col] || 0, now = Date.now();
    if (c && c.docs && c.fullAt > reset && now - c.fullAt < MAX_AGE) {
      const delta = snapDocs(await FS.getDocs(FS.query(baseQuery(), FS.where("updatedAt", ">", (c.since || 0) - SKEW))));
      Object.assign(c.docs, delta); c.since = now; await put(key, c);
      return c;
    }
    const docs = snapDocs(await FS.getDocs(baseQuery()));
    const out = { docs, fullAt: now, since: now };
    await put(key, out);
    return out;
  }
  const colQ = col => () => FS.collection(FS.db, col);

  async function load(col) { return (await fresh(col, col, colQ(col))).docs; }

  // only documents whose `field` is one of `values` (e.g. labor_days for some months).
  // One cache per collection: changes come from a single "updatedAt >" query (no composite index
  // needed); values not cached yet are read once with "field ==".
  async function loadWhere(col, field, values) {
    const [c0, r] = await Promise.all([getMem(col), resets()]);
    const reset = +r[col] || 0, now = Date.now();
    let c = c0 && c0.docs && c0.vals && c0.fullAt > reset && now - c0.fullAt < MAX_AGE ? c0 : { docs: {}, vals: [], fullAt: now, since: 0 };
    let dirty = c !== c0;
    if (c.vals.length && !asked[col]) {   // changes since the last visit: asked once per page load (FSync.refresh(col) asks again)
      const delta = snapDocs(await FS.getDocs(FS.query(FS.collection(FS.db, col), FS.where("updatedAt", ">", (c.since || 0) - SKEW))));
      Object.assign(c.docs, delta); c.since = now; dirty = true;
    }
    asked[col] = true;
    for (const v of values) {
      if (c.vals.includes(v)) continue;
      const got = snapDocs(await FS.getDocs(FS.query(FS.collection(FS.db, col), FS.where(field, "==", v))));
      Object.assign(c.docs, got); c.vals.push(v); if (!c.since) c.since = now; dirty = true;
    }
    if (dirty) putSoon(col, c); else mem[col] = c;
    const want = new Set(values), out = {};
    Object.entries(c.docs).forEach(([id, d]) => { if (want.has(d[field])) out[id] = d; });
    return out;
  }

  // live: cached copy first, then only changes from Firestore
  const live = {};   // col -> {docs, cb} for watched collections
  function watch(col, cb, onErr) {
    let stop = null, alive = true;
    fresh(col, col, colQ(col)).then(c => {
      if (!alive) return;
      const docs = c.docs; live[col] = { docs, cb }; cb(Object.assign({}, docs));
      stop = FS.onSnapshot(FS.query(FS.collection(FS.db, col), FS.where("updatedAt", ">", (c.since || 0) - SKEW)), snap => {
        let changed = false;
        snap.docChanges().forEach(ch => { if (ch.type === "removed") return; docs[ch.doc.id] = ch.doc.data(); changed = true; });
        if (!changed) return;
        c.since = Date.now(); put(col, c);
        cb(Object.assign({}, docs));
      }, e => onErr && onErr(e));
    }).catch(e => onErr && onErr(e));
    return () => { alive = false; if (stop) stop(); };
  }
  // Local edits: keep the cached copy in step without waiting for the listener
  async function patchLocal(col, ids, del) {
    ids = [].concat(ids); const L = live[col];
    if (L && del) { ids.forEach(id => delete L.docs[id]); L.cb(Object.assign({}, L.docs)); }
    const c = await get(col); if (!c) return; if (del) ids.forEach(id => delete c.docs[id]); await put(col, c);
  }

  // call after deleting docs: drops them here now, and makes every other browser reload col once
  async function markDeleted(col, ids) {
    if (ids) await patchLocal(col, ids, true);
    try { await FS.setDoc(FS.doc(FS.db, "config", "sync"), { reset: { [col]: Date.now() } }, { merge: true }); } catch (e) { console.warn("sync stamp", e); }
    // this browser already dropped the deleted docs, so its copy stays valid; without ids, reload in full next time
    const c = await get(col); if (c) { c.fullAt = ids ? Date.now() + 1 : 0; await put(col, c); }
  }
  root.FSync = { load, loadWhere, watch, markDeleted, refresh: col => { delete asked[col]; } };
})(window);
