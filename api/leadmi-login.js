/**
 * LeadMi sign-in by emailed code.
 *
 * LeadMi's page is static, so it can't send email or keep a code secret. This
 * function does both. It runs on Vercel in the dpm-leadmi project, which deploys
 * this repository; the page itself is still served from GitHub Pages.
 *
 *   POST { action: "status" }                → { ready }  (is the server set up?)
 *   POST { action: "send",   email }         → emails a 6-digit code if the email is in FindMi
 *   POST { action: "verify", email, code }   → { token, role } on the right code
 *   POST { action: "refresh", idToken }      → { token, role } for someone already signed in, re-checked against FindMi
 *
 * `token` is a Firebase custom token for project dpm-trainmi. LeadMi signs in
 * with it (signInWithCustomToken), so Firestore sees a signed-in user. The token
 * carries the claims firestore.rules checks:
 *   lmEmail   the person's email
 *   lmRole    admin | support | viewer | director | coach | manager
 *   lmStores  the store numbers they may read (not set for admin, support and viewer, who read every store).
 *             "" is included for directors and District Managers: records with no store, such as their own certificates.
 *   lmExp     when this access lapses (seconds). LeadMi calls "refresh" well before that; someone removed
 *             from FindMi can't refresh, so their access ends within ACCESS_TTL_S.
 *
 * Codes: 6 random digits, good for 10 minutes, 5 wrong tries and the code is
 * burnt, at most 5 codes per email per hour, and 30 s between sends. Only a
 * salted SHA-256 of the code is stored, in Firestore login_codes/{hash of email}.
 * The service account bypasses the database rules, so the rules should deny
 * login_codes to browsers.
 *
 * Who may sign in is decided here from the FindMi alignment master, plus the
 * Admins list in LeadMi Settings (Firestore config/admins), in this order: that list, viewer, support, admin, FindMi support staff,
 * director, district manager, store. Unknown emails get no code.
 *
 * No dependencies: the Google OAuth and Firebase custom-token JWTs are signed
 * with node's crypto.
 *
 * ── ENVIRONMENT VARIABLES ───────────────────────────────────────────────────
 *   POSTMARK_TOKEN            required  Postmark server API token (same Postmark server as FixMi is fine)
 *   LEADMI_SERVICE_ACCOUNT    required  the whole service-account JSON for dpm-trainmi
 *                                       (Firebase console → Project settings → Service accounts
 *                                       → Generate new private key)
 *   LEADMI_FROM               optional  default "randm@dossaniparadise.com" (must be a Postmark sender)
 *   LEADMI_APP_URL            optional  default "https://dossaniparadise.github.io/DPM-LeadMi/"
 *   LEADMI_MASTER_URL         optional  default the dpm-alignment endpoint
 *   LEADMI_ALLOW_ORIGIN       optional  default "*"
 *   LEADMI_STREAM             optional  Postmark message stream, default "outbound"
 */

const crypto = require("crypto");

const DEFAULTS = {
  from: "randm@dossaniparadise.com",
  appUrl: "https://dossaniparadise.github.io/DPM-LeadMi/",
  masterUrl: "https://alignment-api-khaki.vercel.app/api/dpm-alignment",
  stream: "outbound",
};
const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_TRIES = 5;
const MAX_SENDS_PER_HOUR = 5;
const RESEND_GAP_MS = 30 * 1000;
const ACCESS_TTL_S = 24 * 3600;

// Kept in step with LeadMi's index.html (ADMIN_EMAILS, SUPPORT_STAFF, VIEWER_STAFF).
// ADMIN_EMAILS are admins unless unticked in Settings → Admins, even if FindMi drops them.
const ADMIN_EMAILS = ["itsupport@dossaniparadise.com", "rahim@dossaniparadise.com", "claudia@dossaniparadise.com"];
// Codes go only to company addresses: FindMi can be edited by people outside IT, so an address there isn't enough.
const COMPANY_EMAIL = /^[a-z0-9._%+'-]+@dossaniparadise\.com$/;
// The stores each admin works with: "all", "bk" or "cstore". Settings → Admins saves changes to config/admins "scope".
// Someone ticked with no scope saved gets the Burger Kings, so a gap in the list never opens every store.
const ADMIN_SCOPES = { "claudia@dossaniparadise.com": "bk", "rahim@dossaniparadise.com": "cstore" };
const SCOPE_NAMES = ["all", "bk", "cstore"];
// Always an admin: can't be switched off in Settings, so nobody can lock everyone out. firestore.rules names it too.
const OWNER_EMAIL = "itsupport@dossaniparadise.com";
const SUPPORT_STAFF = ["karim@dossaniparadise.com"];
const VIEWER_STAFF = ["armaan@dossaniparadise.com"];

const lc = v => String(v || "").trim().toLowerCase();
const vals = o => (o && typeof o === "object" ? Object.values(o) : []).filter(x => x && typeof x === "object");
const b64u = b => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const sha256 = s => crypto.createHash("sha256").update(s).digest("hex");
const esc = v => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ---------- who is this? ---------- */
function isRestaurant(r) {
  const d = String(r.division || "").trim();
  if (d) return d === "bk" || d === "subway";
  return /burger\s*king|\bbk\b|subway/i.test(r.storeName || "");
}
/** The LeadMi role for an email, or null if it may not sign in. ticks = config/admins "on": { email: true | false }.
    Admins come only from LeadMi: ADMIN_EMAILS and the ticks, never from FindMi's admins list, which more people can edit.
    A tick on anyone else counts only while FindMi still lists them, so removing a leaver from FindMi is enough. */
function roleFor(master, email, ticks) {
  const e = lc(email), t = Object.prototype.hasOwnProperty.call(ticks || {}, e) ? ticks[e] : undefined;
  if (!COMPANY_EMAIL.test(e)) return null;
  if (e === OWNER_EMAIL || (ADMIN_EMAILS.includes(e) && t !== false)) return "admin";
  const role = findMiRole(master, e);
  return role && t === true ? "admin" : role;
}
/** Which stores an admin works with. scopes = config/admins "scope": { email: "all" | "bk" | "cstore" }. */
function adminScope(email, scopes) {
  const e = lc(email), s = Object.prototype.hasOwnProperty.call(scopes || {}, e) ? scopes[e] : ADMIN_SCOPES[e];
  return e === OWNER_EMAIL ? "all" : SCOPE_NAMES.includes(s) ? s : "bk";
}
function findMiRole(master, e) {
  const M = master || {}, me = o => lc(o.email) === e;
  const tier = t => vals(M.admins).filter(a => lc(a.tier) === t);
  if (vals(M.viewers).concat(tier("viewer")).some(me) || VIEWER_STAFF.includes(e)) return "viewer";
  if (vals(M.supportStaff || M.support).concat(tier("support")).some(me) || SUPPORT_STAFF.includes(e)) return "support";
  if (vals(M.vps).some(me)) return "support";   // FindMi's Support Staff list
  if (vals(M.directors).some(me)) return "director";
  if (vals(M.areaCoaches).some(me)) return "coach";
  if (vals(M.restaurants).some(r => me(r) && (isRestaurant(r) || (isCStore(r) && cstoreCode(r))))) return "manager";   // a store's own email
  return null;
}
const digits = v => String(v || "").replace(/\D/g, "").replace(/^0+/, "");
const storeNo = r => digits(r.storeNumber) || ((String(r.storeName || "").match(/\b(\d{3,6})\b/) || [])[1] || "");
function coachIds(r) {
  let ids = [];
  if (r.assignedAreaCoachIds && typeof r.assignedAreaCoachIds === "object") ids = Object.values(r.assignedAreaCoachIds);
  else if (r.assignedAreaCoachId) ids = [r.assignedAreaCoachId];
  return ids.filter(Boolean);
}
const divisionOf = r => String(r.division || "").trim() || (/burger\s*king|\bbk\b/i.test(r.storeName || "") ? "bk" : "");
/** C-stores, car washes included, go by a code (PQS05, STS, PCW01), the same one cstore.js makes, because both are numbered from 1. */
const GONE = ["nvs", "nashville", "nashvillestore"], gone = s => GONE.includes(lc(s).replace(/[^a-z0-9]/g, ""));   // in FindMi but never in LeadMi, same as cstore.js
const isCStore = r => /^(cstore|carwash)$/.test(String(r.division || "").trim()) && !gone(r.storeNumber) && !gone(r.storeName);
function cstoreCode(r) {
  const raw = String(r.storeNumber || "").replace(/[^a-z0-9]/gi, "").toUpperCase(), d = digits(raw);
  if (/quick\s*stop/i.test(r.storeName || "") && d) return "PQS" + d.padStart(2, "0");
  if (/paradise\s*car\s*wash/i.test(r.storeName || "") && d) return "PCW" + d.padStart(2, "0");
  return /^[A-Z]{3}\d*$/.test(raw) ? raw : "";
}
/** Store numbers an admin limited to one kind of store may read, or null for every store: C-store codes, or
    numbers for the Burger Kings (a number that also belongs to another kind of store is left out). */
function scopeStores(master, scope, aliases) {
  if (scope === "all") return null;
  if (scope === "cstore") return [...new Set(vals((master || {}).restaurants).filter(isCStore).map(cstoreCode).filter(Boolean))].sort();
  const all = vals((master || {}).restaurants), other = new Set(all.filter(r => divisionOf(r) !== scope).map(storeNo));
  const out = withAliases(all.filter(r => divisionOf(r) === scope).map(storeNo).filter(n => !other.has(n)), aliases);
  return out.concat("");   // "" = the District Managers' and Directors' own records
}
function withAliases(list, aliases) {
  const nums = new Set(list.filter(Boolean));
  Object.entries(aliases || {}).forEach(([k, v]) => { if (nums.has(digits(v))) { nums.add(String(k)); nums.add(digits(k)); } });
  nums.delete("");
  return [...nums].sort();
}
/** Store numbers a director, District Manager or store login may read, or null for roles that read every store.
    aliases (Settings → Stores): payroll numbers that stand for a FindMi store. */
function storesFor(master, email, role, aliases) {
  if (!["director", "coach", "manager"].includes(role)) return null;
  const e = lc(email), M = master || {}, rests = vals(M.restaurants).filter(isRestaurant);
  const idOf = g => Object.keys(g || {}).find(id => g[id] && lc(g[id].email) === e);
  let mine = [], cs = [];
  const cstores = vals(M.restaurants).filter(isCStore);
  if (role === "director") {
    const id = idOf(M.directors), dms = new Set(Object.keys(M.areaCoaches || {}).filter(c => (M.areaCoaches[c] || {}).assignedDirectorId === id));
    const under = r => r.assignedDirectorId === id || coachIds(r).some(c => dms.has(c));
    mine = rests.filter(under); cs = cstores.filter(under);
  } else if (role === "coach") {
    const id = idOf(M.areaCoaches);
    mine = rests.filter(r => coachIds(r).includes(id)); cs = cstores.filter(r => coachIds(r).includes(id));
  } else {
    mine = rests.filter(r => lc(r.email) === e).slice(0, 1);
    if (!mine.length) return cstores.filter(r => lc(r.email) === e).map(cstoreCode).filter(Boolean).slice(0, 1);   // a C-store's GM: that one code, no payroll aliases
  }
  const out = withAliases(mine.map(storeNo), aliases);
  return role === "manager" ? out : out.concat([...new Set(cs.map(cstoreCode).filter(Boolean))].sort(), "");
}
function nameFor(master, email) {
  const e = lc(email), M = master || {};
  const groups = [M.vps, M.directors, M.areaCoaches, M.admins, M.viewers];
  for (const g of groups) { const hit = vals(g).find(o => lc(o.email) === e); if (hit && hit.name) return String(hit.name); }
  return "";
}

/* ---------- Google service account ---------- */
/* Read the service-account key. Pasting the JSON into a one-line box can mangle it (newlines turned
   into real line breaks inside the key, wrapping quotes, base64), so fall back to pulling the three
   fields we need out of the text. saProblem says what went wrong, never the key itself. */
let saProblem = "";
function serviceAccount() {
  let raw = String(process.env.LEADMI_SERVICE_ACCOUNT || "").trim();
  saProblem = "";
  if (!raw) { saProblem = "LEADMI_SERVICE_ACCOUNT is not set"; return null; }
  if (/^['"`]/.test(raw) && raw.slice(-1) === raw[0]) raw = raw.slice(1, -1).trim();
  if (!raw.startsWith("{")) { try { const d = Buffer.from(raw, "base64").toString("utf8"); if (d.trim().startsWith("{")) raw = d.trim(); } catch (e) {} }
  let sa = null;
  try { sa = JSON.parse(raw); } catch (e) {
    const field = k => { const m = raw.match(new RegExp('"' + k + '"\\s*:\\s*"([^"]*)"')); return m ? m[1] : ""; };
    const key = raw.match(/-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----/);
    sa = { project_id: field("project_id"), client_email: field("client_email"), private_key: key ? key[0] : "" };
  }
  if (!sa || typeof sa !== "object") { saProblem = "LEADMI_SERVICE_ACCOUNT isn't the key file's JSON"; return null; }
  const missing = ["project_id", "client_email", "private_key"].filter(k => !sa[k]);
  if (missing.length) { saProblem = "LEADMI_SERVICE_ACCOUNT is missing " + missing.join(", ") + " (" + raw.length + " characters pasted)"; return null; }
  // Rebuild the PEM so it works whether its line breaks arrived as \n, real newlines or spaces.
  const body = String(sa.private_key).replace(/\\n/g, "\n").replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  sa.private_key = "-----BEGIN PRIVATE KEY-----\n" + body.match(/.{1,64}/g).join("\n") + "\n-----END PRIVATE KEY-----\n";
  try { crypto.createPrivateKey(sa.private_key); } catch (e) { saProblem = "The private key in LEADMI_SERVICE_ACCOUNT can't be read"; return null; }
  return sa;
}
function signJwt(sa, payload) {
  const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.createSign("RSA-SHA256").update(head + "." + body).sign(sa.private_key);
  return head + "." + body + "." + b64u(sig);
}
let cachedToken = null;   // { token, exp } survives between warm invocations
async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.exp - 60 > now) return cachedToken.token;
  const assertion = signJwt(sa, { iss: sa.client_email, scope: "https://www.googleapis.com/auth/datastore", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 });
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + assertion,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("Google sign-in for the service account failed: " + (j.error_description || j.error || r.status));
  cachedToken = { token: j.access_token, exp: now + (j.expires_in || 3600) };
  return cachedToken.token;
}
function customToken(sa, email, role, stores, scope) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { lmEmail: email, lmRole: role, lmExp: now + ACCESS_TTL_S };
  if (stores) claims.lmStores = stores;
  if (scope) claims.lmScope = scope;
  if (JSON.stringify(claims).length > 1000) throw new Error("This login covers too many stores for one sign-in token.");   // Firebase's limit
  return signJwt(sa, {
    iss: sa.client_email, sub: sa.client_email,
    aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
    iat: now, exp: now + 3600,
    uid: "lm_" + sha256(email).slice(0, 28),
    claims,
  });
}

/* ---------- checking a Firebase ID token (for "refresh") ---------- */
let certCache = null;   // { certs, until }
async function googleCerts() {
  if (certCache && certCache.until > Date.now()) return certCache.certs;
  const r = await fetch("https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com");
  if (!r.ok) throw new Error("Couldn't load Google's sign-in keys (" + r.status + ")");
  certCache = { certs: await r.json(), until: Date.now() + 3600 * 1000 };
  return certCache.certs;
}
/** The token's claims if Firebase signed it for this project and it hasn't expired, else null. */
async function readIdToken(sa, token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  let head, body;
  try { head = JSON.parse(Buffer.from(parts[0], "base64url")); body = JSON.parse(Buffer.from(parts[1], "base64url")); } catch (e) { return null; }
  if (!head || head.alg !== "RS256" || !body) return null;
  const certs = await googleCerts();
  if (!Object.prototype.hasOwnProperty.call(certs, head.kid)) return null;
  if (!crypto.createVerify("RSA-SHA256").update(parts[0] + "." + parts[1]).verify(certs[head.kid], Buffer.from(parts[2], "base64url"))) return null;
  const now = Math.floor(Date.now() / 1000);
  if (body.aud !== sa.project_id || body.iss !== "https://securetoken.google.com/" + sa.project_id || !(body.exp > now)) return null;
  return body;
}

/* ---------- Firestore (REST) ---------- */
const docsUrl = sa => `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents`;
function plain(v) {
  if (!v) return null;
  if ("mapValue" in v) return fieldsOf(v.mapValue);
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(plain);
  if ("integerValue" in v) return Number(v.integerValue);
  if ("nullValue" in v) return null;
  return Object.values(v)[0];
}
const fieldsOf = d => Object.fromEntries(Object.entries((d && d.fields) || {}).map(([k, v]) => [k, plain(v)]));
async function readDoc(sa, path) {
  const r = await fetch(docsUrl(sa) + "/" + path, { headers: { Authorization: "Bearer " + await accessToken(sa) } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("Couldn't read the database (" + r.status + ")");
  return fieldsOf(await r.json());
}
/** Settings → Admins: { on: who is ticked on or off, scope: which stores each works with }. A failed read throws: guessing could hand admin back to someone switched off. */
async function adminList(sa) { const d = await readDoc(sa, "config/admins") || {}; return { on: d.on || {}, scope: d.scope || {} }; }
/** A custom token with the stores FindMi and the Settings aliases give this person right now. */
async function grant(sa, master, email, role, list) {
  const scope = role === "admin" ? adminScope(email, list.scope) : "";
  const find = aliases => scope ? scopeStores(master, scope, aliases) : storesFor(master, email, role, aliases);
  const stores = find({}) && find((await readDoc(sa, "config/app") || {}).storeAliases);
  return { token: customToken(sa, email, role, stores, scope), role, email };
}

/* ---------- login_codes/{id} in Firestore (REST) ---------- */
function docUrl(sa, id) { return `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/login_codes/${id}`; }
async function readCode(sa, id) {
  const r = await fetch(docUrl(sa, id), { headers: { Authorization: "Bearer " + await accessToken(sa) } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("Couldn't read the code store (" + r.status + ")");
  const doc = await r.json(), f = doc.fields || {};
  return {
    at: doc.updateTime || "",   // which save this is; writeCode only replaces the one it was given
    hash: (f.hash || {}).stringValue || "",
    salt: (f.salt || {}).stringValue || "",
    exp: Number((f.exp || {}).integerValue || 0),
    tries: Number((f.tries || {}).integerValue || 0),
    sends: ((f.sends || {}).arrayValue || {}).values ? f.sends.arrayValue.values.map(v => Number(v.integerValue)) : [],
  };
}
/** Saves over the record as it was read (prev from readCode, or null when there was none). Returns the new save's time, or "" if the record changed meanwhile, and then nothing is saved. */
async function writeCode(sa, id, d, prev) {
  const fields = {
    hash: { stringValue: d.hash }, salt: { stringValue: d.salt },
    exp: { integerValue: String(d.exp) }, tries: { integerValue: String(d.tries) },
    sends: { arrayValue: { values: d.sends.map(t => ({ integerValue: String(t) })) } },
  };
  const url = docUrl(sa, id), name = url.slice(url.indexOf("projects/")), currentDocument = prev ? { updateTime: prev.at } : { exists: false };
  const r = await fetch(url.slice(0, url.lastIndexOf("/login_codes/")) + ":commit", { method: "POST", headers: { Authorization: "Bearer " + await accessToken(sa), "Content-Type": "application/json" }, body: JSON.stringify({ writes: [{ update: { name, fields }, currentDocument }] }) });
  const j = await r.json().catch(() => ({}));
  if (r.ok) return j.writeResults[0].updateTime;
  if (["FAILED_PRECONDITION", "ALREADY_EXISTS", "ABORTED", "NOT_FOUND"].includes((j.error || {}).status)) return "";
  throw new Error("Couldn't save the code (" + r.status + ")");
}

/* ---------- email ---------- */
function codeEmail(code, appUrl, name) {
  const first = String(name || "").trim().split(/\s+/)[0];
  const text = `${first ? "Hi " + first + ",\n\n" : ""}Your LeadMi sign-in code is ${code}\n\nIt works for 10 minutes. If you didn't try to sign in, you can ignore this email.\n\n${appUrl}`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:440px;margin:0 auto;padding:24px;color:#1f2937">
  <div style="font-weight:800;letter-spacing:.08em;color:#251d7f;font-size:13px">DPM LEADMI</div>
  <p style="font-size:15px;margin:18px 0 6px">${first ? "Hi " + esc(first) + ", your" : "Your"} sign-in code is</p>
  <div style="font-size:34px;font-weight:800;letter-spacing:.3em;color:#251d7f;margin:6px 0 14px">${esc(code)}</div>
  <p style="font-size:13px;color:#6b7280;margin:0 0 18px">It works for 10 minutes. If you didn't try to sign in, you can ignore this email.</p>
  <a href="${esc(appUrl)}" style="font-size:13px;color:#251d7f">Open LeadMi</a></div>`;
  return { text, html };
}
async function sendCode(cfg, to, code, name) {
  const { text, html } = codeEmail(code, cfg.appUrl, name);
  const r = await fetch("https://api.postmarkapp.com/email", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "X-Postmark-Server-Token": cfg.token },
    body: JSON.stringify({ From: `DPM LeadMi <${cfg.from}>`, To: to, Subject: `${code} is your LeadMi code`, TextBody: text, HtmlBody: html, MessageStream: cfg.stream, Tag: "leadmi-login" }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ErrorCode) throw new Error("Couldn't send the email: " + (j.Message || r.status));
}

/* ---------- handler ---------- */
module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", process.env.LEADMI_ALLOW_ORIGIN || "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const cfg = {
    token: process.env.POSTMARK_TOKEN || "",
    from: process.env.LEADMI_FROM || DEFAULTS.from,
    appUrl: process.env.LEADMI_APP_URL || DEFAULTS.appUrl,
    masterUrl: process.env.LEADMI_MASTER_URL || DEFAULTS.masterUrl,
    stream: process.env.LEADMI_STREAM || DEFAULTS.stream,
  };
  const sa = serviceAccount();
  let body = {};
  try { body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {}); } catch (e) { return res.status(400).json({ error: "Bad request" }); }
  const action = String(body.action || "");

  if (action === "status") return res.status(200).json({ ready: !!(cfg.token && sa), postmark: !!cfg.token, serviceAccount: !!sa, problem: saProblem || (cfg.token ? "" : "POSTMARK_TOKEN is not set") });
  if (!cfg.token || !sa) return res.status(503).json({ error: "setup", message: "Code sign-in isn't set up on the server yet." });

  const email = lc(body.email);
  try {
    if (action === "refresh") {
      const who = await readIdToken(sa, body.idToken), mail = lc(who && who.lmEmail);
      if (!mail) return res.status(401).json({ error: "signin", message: "Sign in again." });
      const m = await (await fetch(cfg.masterUrl, { cache: "no-store" })).json();
      if (!m || !m.restaurants) throw new Error("Couldn't reach FindMi.");   // an outage must not look like "removed from FindMi"
      const list = await adminList(sa), role = roleFor(m, mail, list.on);
      if (!role) return res.status(401).json({ error: "unknown", message: "Your email isn't in FindMi any more. Ask IT Support for access." });
      return res.status(200).json(await grant(sa, m, mail, role, list));
    }
    if (!COMPANY_EMAIL.test(email)) return res.status(404).json({ error: "unknown", message: "Use your @dossaniparadise.com email." });
    const master = await (await fetch(cfg.masterUrl, { cache: "no-store" })).json();
    const list = await adminList(sa), role = roleFor(master, email, list.on);
    if (!role) return res.status(404).json({ error: "unknown", message: "We couldn't find that email in FindMi. Check it's the email on file." });
    const id = sha256("leadmi-login:" + email);
    const now = Date.now(), busy = () => res.status(429).json({ error: "wait", message: "Wait a few seconds, then try again." });

    if (action === "send") {
      const prev = await readCode(sa, id);
      const sends = (prev ? prev.sends : []).filter(t => now - t < 3600 * 1000);
      if (sends.length && now - Math.max(...sends) < RESEND_GAP_MS) return res.status(429).json({ error: "wait", message: "A code was just sent. Wait a few seconds, then try again." });
      if (sends.length >= MAX_SENDS_PER_HOUR) return res.status(429).json({ error: "limit", message: "Too many codes for this email. Try again in an hour." });
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
      const salt = crypto.randomBytes(16).toString("hex");
      if (!await writeCode(sa, id, { hash: sha256(salt + code), salt, exp: now + CODE_TTL_MS, tries: 0, sends: sends.concat(now) }, prev)) return busy();
      await sendCode(cfg, email, code, nameFor(master, email));
      return res.status(200).json({ ok: true });
    }

    if (action === "verify") {
      const code = String(body.code || "").replace(/\D/g, "");
      // Count the try first, then look at the code.
      let d = null, at = "";
      for (let i = 0; i < 3 && !at; i++) {
        d = await readCode(sa, id);
        if (!d || !d.hash || now > d.exp) return res.status(400).json({ error: "expired", message: "That code has expired. Send a new one." });
        if (d.tries >= MAX_TRIES) return res.status(400).json({ error: "tries", message: "Too many wrong tries. Send a new code." });
        at = await writeCode(sa, id, Object.assign({}, d, { tries: d.tries + 1 }), d);
      }
      if (!at) return busy();
      const ok = code.length === 6 && crypto.timingSafeEqual(Buffer.from(sha256(d.salt + code)), Buffer.from(d.hash));
      if (!ok) {
        const left = MAX_TRIES - d.tries - 1;
        return res.status(400).json({ error: "wrong", message: left > 0 ? `That code isn't right. ${left} ${left === 1 ? "try" : "tries"} left.` : "That code isn't right. Send a new code." });
      }
      if (!await writeCode(sa, id, Object.assign({}, d, { hash: "", exp: 0, tries: 0 }), { at })) return busy();   // one use
      return res.status(200).json(await grant(sa, master, email, role, list));
    }

    return res.status(400).json({ error: "action must be status, send, verify or refresh" });
  } catch (e) {
    console.error("leadmi-login", e);
    return res.status(500).json({ error: "server", message: e.message || "Something went wrong." });
  }
};

module.exports._t = { roleFor, adminScope, scopeStores, storesFor, readIdToken, customToken, signJwt, codeEmail, serviceAccount, accessToken, plain, problem: () => saProblem };
