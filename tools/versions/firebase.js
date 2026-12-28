// Stand-in for Firebase while a version is pictured (picture.js): an in-memory database filled from window.__DB. Every firebase import resolves to this file.
const D = window.__DB, J = x => x === undefined ? x : JSON.parse(JSON.stringify(x)), DEL = { __del: 1 };
const subs = new Set(), later = f => setTimeout(f, 0);
const get = (o, p) => String(p).split(".").reduce((a, k) => a == null ? a : a[k], o);
function merge(a, b) { for (const k in b) { const v = b[k]; if (v && v.__del) delete a[k]; else if (v && v.__un) a[k] = [...new Set([...(a[k] || []), ...v.__un])]; else if (v && typeof v === "object" && !Array.isArray(v) && a[k] && typeof a[k] === "object") merge(a[k], v); else a[k] = J(v); } return a; }
const col = c => D[c] || (D[c] = {});
const dsnap = (c, id) => ({ id, exists: () => id in col(c), data: () => J(col(c)[id]), ref: { c, id } });
const rows = q => Object.keys(col(q.c)).filter(id => (q.w || []).every(([f, op, v]) => { const x = get(col(q.c)[id], f); return op === "==" ? x === v : op === "in" ? v.includes(x) : op === ">" ? x > v : op === ">=" ? x >= v : op === "<" ? x < v : op === "<=" ? x <= v : op === "array-contains" ? (x || []).includes(v) : true; }));
const qsnap = q => { const d = rows(q).map(id => dsnap(q.c, id)); return { docs: d, size: d.length, empty: !d.length, forEach: f => d.forEach(f), docChanges: () => d.map(doc => ({ type: "added", doc })) }; };
const fire = r => r && r.id !== undefined ? dsnap(r.c, r.id) : qsnap(r), ping = () => subs.forEach(s => later(() => subs.has(s) && s.cb(fire(s.r))));
export const initializeApp = () => ({}), getFirestore = () => ({}), collection = (db, c) => ({ c }), doc = (db, c, id) => ({ c: c || db.c, id: id || "x" + Math.random() }), where = (...a) => ({ w: a }), orderBy = () => ({}), limit = () => ({});
export const query = (r, ...k) => ({ c: r.c, w: [...(r.w || []), ...k.filter(x => x.w).map(x => x.w)] }), deleteField = () => DEL, arrayUnion = (...v) => ({ __un: v }), arrayRemove = () => [], serverTimestamp = () => Date.now();
export const getDoc = async r => fire(r), getDocs = async r => fire(r), getDocFromCache = getDoc, getDocsFromCache = getDocs;
export const setDoc = async (r, d, o) => { if (o && o.merge && col(r.c)[r.id]) merge(col(r.c)[r.id], d); else col(r.c)[r.id] = merge({}, d); ping(); }, updateDoc = (r, d) => setDoc(r, d, { merge: true }), addDoc = async (r, d) => setDoc(doc(0, r.c), d), deleteDoc = async r => { delete col(r.c)[r.id]; ping(); };
export const writeBatch = () => { const o = []; return { set: (...a) => o.push(() => setDoc(...a)), update: (...a) => o.push(() => updateDoc(...a)), delete: r => o.push(() => deleteDoc(r)), commit: async () => { for (const f of o) await f(); } }; };
export const onSnapshot = (r, cb) => { const s = { r, cb }; subs.add(s); later(() => subs.has(s) && cb(fire(r))); return () => subs.delete(s); };
export const count = () => ({ n: 1 }), sum = f => ({ f }), getAggregateFromServer = async (q, a) => ({ data: () => Object.fromEntries(Object.entries(a).map(([k, x]) => [k, x.n ? rows(q).length : rows(q).reduce((t, id) => t + (+col(q.c)[id][x.f] || 0), 0)])) });
const user = { getIdTokenResult: async () => ({ claims: { lmEmail: "itsupport@dossaniparadise.com", lmRole: "admin", lmScope: "all", lmStores: [], lmExp: Date.now() / 1000 + 86400 } }), getIdToken: async () => "demo" };
export const getAuth = () => ({ currentUser: user }), signInWithCustomToken = async () => ({ user }), onAuthStateChanged = (a, f) => later(() => f(user)), signOut = async () => {}, enableIndexedDbPersistence = async () => {}, initializeFirestore = getFirestore, persistentLocalCache = () => ({}), persistentMultipleTabManager = () => ({});
