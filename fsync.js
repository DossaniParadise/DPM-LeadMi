/* ============================================================
   LeadMi · Firestore read saver

   Firestore's free plan allows 50,000 document reads a day. Reading whole
   collections on every page load (employees, labor_people, bench, ...)
   costs thousands of reads per visit, so a few dozen visits used it all.

   This keeps a copy of each collection in the browser (IndexedDB) and asks
   Firestore only for documents changed since the last visit, using each
   document's updatedAt (every LeadMi write sets it). A visit with nothing
   new costs about one read per collection instead of one per document.

   "Changed since" looks back 15 minutes further than the last visit, in case
   someone's clock runs behind. After an import or another bulk change that
   would read every changed document again on each refresh, so when more than
   a few are in that window we read only what is newer than our copy and ask
   Firestore for one total (how many documents, and the sum of their
   updatedAt). If it matches our copy nothing was missed; if not, the window
   is read again.

   Deleted documents can't be found by "changed since", so code that deletes
   calls FSync.markDeleted(collection, ids). That lists them in config/sync,
   and every browser drops just those. Without ids (or with thousands) every
   browser reloads that collection in full once instead. Copies older than
   7 days are also reloaded in full, as a safety net.

   Store managers, DMs and DOs only download their own stores: pass a scope
   {field, values} (e.g. {field: "storeNum", values: ["2479", "5826"]}). A scoped
   copy is cached on its own and asks for changes with "field in values and
   updatedAt >", which needs a composite index (firestore.indexes.json). Until
   that index exists the query fails, and the scoped copy is read in full
   instead, which is still only that person's stores.

   API
     FSync.watch(col, cb, onErr, scope)   live: cb(docsById) now and on every change
     FSync.load(col, scope)               one-time: Promise<docsById>
     FSync.loadWhere(col, field, values, scope)   like load, but only docs whose field is in values
     FSync.markDeleted(col)      call after deleting docs from col
     FSync.markMoved(col)        call after docs change store, so scoped copies (other people's) reload
   ============================================================ */
(function (root) {
  "use strict";
  const DB = "leadmi-cache", STORE = "cols", VERSION = 1, MAX_AGE = 7 * 864e5;
  // "since" = when this browser last asked (its own clock), minus 15 minutes in case a writer's clock runs behind.
  // Anything written before that was already in the answer we got then.
  const SKEW = 15 * 6e4;
  const FEW = 20;          // this many changed documents or fewer in the 15 minutes: just read them again
  const GONE_MAX = 2000;   // most deleted ids listed in config/sync; past that, browsers reload the collection instead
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

  // config/sync: { reset: { employees: ms, ... }, moved: { employees: ms, ... }, gone: { employees: { id: ms, ... } } } — read
  // once per page load. reset: every copy reloads. moved: docs changed store, only scoped copies reload. gone: docs deleted
  // in the last 7 days, which every copy drops.
  let syncP = null;
  function resets() {
    if (!syncP) syncP = FS.getDoc(FS.doc(FS.db, "config", "sync")).then(s => { const d = s.exists() ? s.data() : {}; return { reset: d.reset || {}, moved: d.moved || {}, gone: d.gone || {} }; }).catch(() => ({ reset: {}, moved: {}, gone: {} }));
    return syncP;
  }
  const stampFor = (r, col, sc) => Math.max(+r.reset[col] || 0, sc ? +r.moved[col] || 0 : 0);
  // a document saved again after it was deleted (its updatedAt is later) stays
  function dropGone(r, col, docs) { Object.entries(r.gone[col] || {}).forEach(([id, ms]) => { if (docs[id] && !(+docs[id].updatedAt > ms)) delete docs[id]; }); }
  const snapDocs = snap => { const o = {}; snap.forEach(d => o[d.id] = d.data()); return o; };

  // scope: null/undefined = whole collection, else {field, values}. "in" takes at most 30 values per query.
  const keyOf = (col, sc) => sc ? col + "|" + sc.field + "=" + sc.values.slice().sort().join(",") : col;
  const chunks = v => { const out = []; for (let i = 0; i < v.length; i += 30) out.push(v.slice(i, i + 30)); return out; };
  const queries = (col, sc, ...cons) => {
    const ref = FS.collection(FS.db, col);
    if (!sc) return [cons.length ? FS.query(ref, ...cons) : ref];
    return chunks(sc.values).map(ch => FS.query(ref, FS.where(sc.field, "in", ch), ...cons));
  };
  async function getMany(col, sc, ...cons) {
    const out = {};
    for (const q of queries(col, sc, ...cons)) Object.assign(out, snapDocs(await FS.getDocs(q)));
    return out;
  }
  // a scoped "changed since" query needs a composite index; without it Firestore answers failed-precondition
  const noIndex = {};
  const missingIndex = e => e && (e.code === "failed-precondition" || /index/i.test(e.message || ""));
  function warnIndex(col, sc, e) {
    if (noIndex[col]) return; noIndex[col] = true;
    console.warn("LeadMi: add the Firestore index for " + col + " (" + sc.field + " + updatedAt) so scoped visits only read changes. Reading this scope in full for now.", e && e.message);
  }

  // Where "changed since" starts for copy c: the 15-minute window, and, when a bulk change fills it, the newest change we have.
  function windowOf(c) {
    const from = (c.since || 0) - SKEW, now = Date.now();
    const held = Object.values(c.docs).map(d => +d.updatedAt || 0).filter(t => t > from);
    return { from, held, bulk: held.length > FEW, last: Math.min(now, held.reduce((a, t) => t > a ? t : a, from)) };
  }
  // Is every document changed after `from` already in c? One read per 1,000 documents, however many there are.
  async function sameAsServer(c, col, sc, from) {
    if (!FS.getAggregateFromServer) return false;
    try {
      let n = 0, sum = 0;
      for (const q of queries(col, sc, FS.where("updatedAt", ">", from))) {
        const a = (await FS.getAggregateFromServer(q, { n: FS.count(), sum: FS.sum("updatedAt") })).data(); n += a.n; sum += a.sum || 0;
      }
      const mine = Object.values(c.docs).map(d => +d.updatedAt || 0).filter(t => t > from);
      return n === mine.length && sum === mine.reduce((a, t) => a + t, 0);
    } catch (e) { return false; }
  }
  // Brings c's documents up to date with everything changed since the last visit
  async function catchUp(c, col, sc) {
    const w = windowOf(c);
    if (w.bulk) {
      Object.assign(c.docs, await getMany(col, sc, FS.where("updatedAt", ">", w.last)));
      if (await sameAsServer(c, col, sc, w.from)) return;
    }
    Object.assign(c.docs, await getMany(col, sc, FS.where("updatedAt", ">", w.from)));
  }

  // returns {docs, since} with the cache brought up to date
  async function fresh(col, sc) {
    const key = keyOf(col, sc);
    const [c, r] = await Promise.all([get(key), resets()]);
    if (col === "employees" && c && c.docs) Object.values(c.docs).forEach(d => { delete d.id; });   // old imports kept a Paycom code here
    const reset = stampFor(r, col, sc), now = Date.now();
    if (c && c.docs && c.fullAt > reset && now - c.fullAt < MAX_AGE && !(sc && noIndex[col])) {
      try {
        dropGone(r, col, c.docs); await catchUp(c, col, sc);
        c.since = now; await put(key, c);
        return c;
      } catch (e) { if (!sc || !missingIndex(e)) throw e; warnIndex(col, sc, e); }
    }
    const docs = await getMany(col, sc);
    const out = { docs, fullAt: now, since: now };
    await put(key, out);
    return out;
  }

  async function load(col, sc) {
    if (sc && !sc.values.length) return {};
    return (await fresh(col, sc)).docs;
  }

  // only documents whose `field` is one of `values` (e.g. labor_days for some months), within an optional scope.
  // One cache per collection and scope: changes come from a single "updatedAt >" query; values not cached yet
  // are read once with "field ==".
  async function loadWhere(col, field, values, sc) {
    if (sc && !sc.values.length) return {};
    const key = keyOf(col, sc);
    const [c0, r] = await Promise.all([getMem(key), resets()]);
    const reset = stampFor(r, col, sc), now = Date.now();
    let c = c0 && c0.docs && c0.vals && c0.fullAt > reset && now - c0.fullAt < MAX_AGE ? c0 : { docs: {}, vals: [], fullAt: now, since: 0 };
    let dirty = c !== c0;
    if (c.vals.length && !asked[key]) {   // changes since the last visit: asked once per page load (FSync.refresh(col) asks again)
      let done = false;
      if (!(sc && noIndex[col])) {
        try { dropGone(r, col, c.docs); await catchUp(c, col, sc); done = true; }
        catch (e) { if (!sc || !missingIndex(e)) throw e; warnIndex(col, sc, e); }
      }
      if (done) c.since = now;
      else c = { docs: {}, vals: [], fullAt: now, since: 0 };   // no index yet: read the values asked for again, below
      dirty = true;
    }
    asked[key] = true;
    for (const v of values) {
      if (c.vals.includes(v)) continue;
      let got;
      try { got = await getMany(col, sc, FS.where(field, "==", v)); }
      catch (e) {   // in case Firestore wants an index for "scope in" + "field ==": read the value and keep the scope here
        if (!sc || !missingIndex(e)) throw e;
        const keep = new Set(sc.values); got = {};
        Object.entries(await getMany(col, null, FS.where(field, "==", v))).forEach(([id, d]) => { if (keep.has(d[sc.field])) got[id] = d; });
      }
      Object.assign(c.docs, got);
      c.vals.push(v); if (!c.since) c.since = now; dirty = true;
    }
    if (dirty) putSoon(key, c); else mem[key] = c;
    const want = new Set(values), out = {};
    Object.entries(c.docs).forEach(([id, d]) => { if (want.has(d[field])) out[id] = d; });
    return out;
  }

  // live: cached copy first, then only changes from Firestore
  const live = {};   // col -> {docs, cb, key} for watched collections
  function watch(col, cb, onErr, sc) {
    let stops = [], alive = true;
    if (sc && !sc.values.length) { let on = true; Promise.resolve().then(() => { if (on) cb({}); }); return () => { on = false; }; }   // later, like a real answer: callers set their unsubscribe first
    const key = keyOf(col, sc);
    fresh(col, sc).then(c => {
      if (!alive) return;
      const docs = c.docs; live[col] = { docs, cb, key }; cb(Object.assign({}, docs));
      const listen = cons => queries(col, sc, ...cons).map(q => FS.onSnapshot(q, snap => {
        let changed = false;
        snap.docChanges().forEach(ch => { if (ch.type === "removed") return; docs[ch.doc.id] = ch.doc.data(); changed = true; });
        if (!changed) return;
        c.since = Date.now(); put(key, c);
        cb(Object.assign({}, docs));
      }, e => {
        // scoped listener without its index: listen to the whole scope instead (reads it once more)
        if (sc && missingIndex(e) && cons.length) { warnIndex(col, sc, e); stops.forEach(f => f()); if (alive) stops = listen([]); return; }
        if (onErr) onErr(e);
      }));
      const w = windowOf(c);
      stops = listen(sc && noIndex[col] ? [] : [FS.where("updatedAt", ">", w.bulk ? w.last : w.from)]);
    }).catch(e => onErr && onErr(e));
    return () => { alive = false; stops.forEach(f => f()); };
  }
  // Local edits: keep the cached copy in step without waiting for the listener
  async function patchLocal(col, ids, del) {
    ids = [].concat(ids); const L = live[col];
    if (L && del) { ids.forEach(id => delete L.docs[id]); L.cb(Object.assign({}, L.docs)); }
    const key = L ? L.key : col;
    const c = await get(key); if (!c) return; if (del) ids.forEach(id => delete c.docs[id]); await put(key, c);
  }

  // call after deleting docs: drops them here now, and lists them so every other browser drops them on its next visit.
  // Without ids, every browser reloads col in full once.
  async function markDeleted(col, ids) {
    ids = ids ? [].concat(ids) : null;
    if (ids) await patchLocal(col, ids, true);
    const ref = FS.doc(FS.db, "config", "sync"), now = Date.now(); let listed = false;
    if (ids && ids.length <= GONE_MAX) try {
      const s = await FS.getDoc(ref), had = ((s.exists() ? s.data() : {}).gone || {})[col] || {}, next = {};
      const old = Object.keys(had).filter(id => now - had[id] > MAX_AGE);   // every copy has reloaded since
      if (Object.keys(had).length - old.length + ids.length <= GONE_MAX) {
        old.forEach(id => next[id] = FS.deleteField()); ids.forEach(id => next[id] = now);
        if (ids.length) await FS.setDoc(ref, { gone: { [col]: next } }, { merge: true });
        listed = true;
      }
    } catch (e) { console.warn("deleted list", e); }
    if (listed) return;
    try { await FS.setDoc(ref, { reset: { [col]: Date.now() } }, { merge: true }); } catch (e) { console.warn("sync stamp", e); }
    // this browser already dropped the deleted docs, so its copy stays valid; without ids, reload in full next time
    const key = live[col] ? live[col].key : col;
    const c = await get(key); if (c) { c.fullAt = ids ? Date.now() + 1 : 0; await put(key, c); }
  }
  // call after docs move between stores: a scoped copy can't see a doc leave its stores, so scoped copies reload
  // (a store's worth of reads each); whole-collection copies pick the move up as an ordinary change.
  async function markMoved(col) {
    try { await FS.setDoc(FS.doc(FS.db, "config", "sync"), { moved: { [col]: Date.now() } }, { merge: true }); } catch (e) { console.warn("sync stamp", e); }
  }
  // Drop saved copies of col that belong to someone else's access (another scope, or every store) from this browser.
  async function keepOnly(col, sc) {
    const d = await idb(); if (!d) return; const keep = keyOf(col, sc);
    return new Promise(res => { try {
      const t = d.transaction(STORE, "readwrite"), st = t.objectStore(STORE), q = st.getAllKeys();
      q.onsuccess = () => q.result.forEach(k => { if (k !== keep && (k === col || String(k).startsWith(col + "|"))) { st.delete(k); delete mem[k]; delete asked[k]; } });
      t.oncomplete = () => res(); t.onerror = () => res();
    } catch (e) { res(); } });
  }
  root.FSync = { keepOnly, load, loadWhere, watch, markDeleted, markMoved, refresh: col => { Object.keys(asked).forEach(k => { if (k === col || k.startsWith(col + "|")) delete asked[k]; }); } };
})(window);
