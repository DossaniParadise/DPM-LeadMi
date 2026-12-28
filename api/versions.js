/* LeadMi: saves versions for the slideshow (versions.js), and hands them to itsupport@ only.
 *
 *   POST { entry, pics }   saves a version
 *   POST { have: true }     -> { have: [58, 66, …] }, the version numbers already saved, so a missed one can be caught up
 *   Both with "Authorization: Bearer <token>", from .github/workflows/versions.yml after a merge to main.
 *   POST { idToken }            -> { list: [version, …] }, oldest first
 *   POST { idToken, picture }   -> { img }
 *   Both with itsupport@'s own LeadMi sign-in. Anyone else gets 401. No database rule opens the collection, so there is no other way to read it.
 *
 * There is no password to keep or leak: GitHub signs the token for that one run, and this checks that it came from this repository's own
 * versions.yml on main. Nobody else can get one. It can only add to the Firestore collection "versions".
 * The service account is the one leadmi-login.js already uses, so there is nothing to set up. */
"use strict";
const crypto = require("crypto"), { serviceAccount, accessToken, readIdToken, plain } = require("./leadmi-login.js")._t;
const ISS = "https://token.actions.githubusercontent.com", AUD = "leadmi-versions", REPO_ID = "1503561220", FLOW = "/.github/workflows/versions.yml@refs/heads/main";
const OWNER = "itsupport@dossaniparadise.com";   // the same as OWNER_EMAIL in leadmi-login.js
const MAX_PIC = 700000;   // a Firestore record holds 1 MB

async function fromMain(token) {
  const parts = String(token || "").split("."); if (parts.length !== 3) return false;
  let head, c; try { head = JSON.parse(Buffer.from(parts[0], "base64url")); c = JSON.parse(Buffer.from(parts[1], "base64url")); } catch (e) { return false; }
  if (!head || head.alg !== "RS256" || !c) return false;
  const r = await fetch(ISS + "/.well-known/jwks"); if (!r.ok) throw new Error("Couldn't load GitHub's keys (" + r.status + ")");
  const jwk = ((await r.json()).keys || []).find(k => k.kid === head.kid && k.kty === "RSA"); if (!jwk) return false;
  if (!crypto.createVerify("RSA-SHA256").update(parts[0] + "." + parts[1]).verify(crypto.createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(parts[2], "base64url"))) return false;
  const now = Date.now() / 1000;
  return c.iss === ISS && c.aud === AUD && c.exp > now && !(c.nbf > now + 60) && String(c.repository_id) === REPO_ID && c.ref === "refs/heads/main"
    && c.event_name === "push" && String(c.workflow_ref || "").endsWith(FLOW);
}
const text = (v, n) => String(v == null ? "" : v).slice(0, n);
// Only what the slideshow uses, in the shape it expects. null when it isn't a version.
function clean(b) {
  const e = b && b.entry, v = e && e.v, pics = b && b.pics; if (!Number.isInteger(v) || v < 1 || v > 99999 || !pics || typeof pics !== "object") return null;
  const ids = Object.keys(pics); if (!ids.length || !ids.every(k => (k === String(v) || k === v + "s") && /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(pics[k]) && pics[k].length <= MAX_PIC)) return null;
  const box = (Array.isArray(e.box) ? e.box : []).slice(0, 6).filter(x => Array.isArray(x) && x.length === 4 && x.every(Number.isFinite)).map(([left, top, width, height]) => ({ left, top, width, height }));
  if (!ids.includes(String(v))) return null;
  const x = { v, date: /^\d{4}-\d\d-\d\d$/.test(e.date) ? e.date : "", title: text(e.title, 200), problem: text(e.problem, 600), fix: text(e.fix, 600), bubble: text(e.bubble, 300), pic: String(v), also: ids.includes(v + "s") ? v + "s" : "", box };
  return { x, pics };
}
const enc = v => typeof v === "number" ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : v && typeof v === "object" ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, y]) => [k, enc(y)])) } } : { stringValue: v };
const docUrl = (sa, id) => `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents/versions/${id}`;
async function patch(sa, id, d, mask) {   // mask: change only these fields, so the other versions in the list stay
  const r = await fetch(`${docUrl(sa, id)}?${mask.map(m => "updateMask.fieldPaths=" + encodeURIComponent(m)).join("&")}`, { method: "PATCH", headers: { Authorization: "Bearer " + await accessToken(sa), "Content-Type": "application/json" }, body: JSON.stringify({ fields: enc(d).mapValue.fields }) });
  if (!r.ok) throw new Error(`Couldn't save versions/${id} (${r.status})`);
}
async function read(sa, id) {
  const r = await fetch(docUrl(sa, id), { headers: { Authorization: "Bearer " + await accessToken(sa) } }); if (r.status === 404) return {};
  if (!r.ok) throw new Error(`Couldn't read versions/${id} (${r.status})`);
  return plain({ mapValue: await r.json() });
}
const saved = async sa => Object.values((await read(sa, "index")).list || {}).sort((a, b) => a.v - b.v);
module.exports = async (req, res) => {
  const say = (code, body) => { res.statusCode = code; res.setHeader("Content-Type", "application/json"); res.setHeader("Cache-Control", "no-store"); res.end(JSON.stringify(body)); };
  // The page is on another address, so the browser asks first. What it gets still depends on the sign-in.
  res.setHeader("Access-Control-Allow-Origin", "*"); res.setHeader("Access-Control-Allow-Headers", "Content-Type"); res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
  if (req.method !== "POST") return say(405, { error: "POST only" });
  try {
    const b = typeof req.body === "string" ? JSON.parse(req.body) : req.body, sa = serviceAccount(); if (!sa) return say(503, { error: "The server isn't set up" });
    if (b && b.idToken) {
      const who = await readIdToken(sa, b.idToken); if (!who || who.lmEmail !== OWNER) return say(401, { error: "Only IT Support can see this" });
      if (!b.picture) return say(200, { list: await saved(sa) });
      return /^\d+s?$/.test(b.picture) ? say(200, { img: (await read(sa, b.picture)).img || "" }) : say(400, { error: "Not a picture" });
    }
    if (!(await fromMain(String((req.headers || {}).authorization || "").replace(/^Bearer /, "")))) return say(401, { error: "Not LeadMi's own merge" });
    const c = clean(b), asks = !!b && b.have === true; if (!c && !asks) return say(400, { error: "Not a version" });
    if (asks) return say(200, { have: (await saved(sa)).map(x => x.v) });
    for (const [id, img] of Object.entries(c.pics)) await patch(sa, id, { img, updatedAt: Date.now() }, ["img", "updatedAt"]);   // pictures first: the list never names one that isn't there
    await patch(sa, "index", { list: { [c.x.v]: c.x }, updatedAt: Date.now() }, ["updatedAt", `list.\`${c.x.v}\``]);
    say(200, { ok: true, v: c.x.v });
  } catch (e) { console.error("versions", e); say(500, { error: "Couldn't save" }); }
};
module.exports._t = { clean };
