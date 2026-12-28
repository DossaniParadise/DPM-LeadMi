/* The version slideshow: who may save a version, and the words taken from a pull request. Run: node --test tests/versions.test.js */
const test = require("node:test"), assert = require("node:assert"), crypto = require("crypto"), Module = require("module");
const A = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }), B = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
process.env.LEADMI_SERVICE_ACCOUNT = JSON.stringify({ project_id: "demo", client_email: "sa@demo", private_key: A.privateKey.export({ type: "pkcs8", format: "pem" }) });
let writes = [], INDEX = null, said = "";
global.fetch = async (url, o = {}) => { const j = b => ({ ok: true, status: 200, json: async () => b });
  if (/jwks/.test(url)) return j({ keys: [{ ...A.publicKey.export({ format: "jwk" }), kid: "k1" }] });
  if (/x509/.test(url)) return { ...j({ g1: A.publicKey.export({ type: "spki", format: "pem" }) }), headers: { get: () => "max-age=60" } };
  if (/oauth2/.test(url)) return j({ access_token: "t" });
  if (!o.method && /versions\/300$/.test(url)) return j({ fields: { img: { stringValue: PIC } } });
  if (!o.method) return INDEX ? j(INDEX) : { ok: false, status: 404 };
  writes.push({ url: decodeURIComponent(url), body: JSON.parse(o.body) }); return j({}); };
const api = require("../api/versions.js"), b64 = x => Buffer.from(JSON.stringify(x)).toString("base64url"), now = Math.floor(Date.now() / 1000);
const OK = { iss: "https://token.actions.githubusercontent.com", aud: "leadmi-versions", exp: now + 300, nbf: now - 5, repository_id: "1503561220", ref: "refs/heads/main", event_name: "push", workflow_ref: "DossaniParadise/DPM-LeadMi/.github/workflows/versions.yml@refs/heads/main" };
const sign = (c, key = A, head = { alg: "RS256", kid: "k1" }) => { const s = b64(head) + "." + b64(c); return s + "." + crypto.createSign("RSA-SHA256").update(s).sign(key.privateKey).toString("base64url"); };
const PIC = "data:image/webp;base64,AAAA", BODY = { entry: { v: 300, date: "2027-01-02", title: "T", problem: "P", fix: "F", box: [[1, 2, 3.5, 4]] }, pics: { 300: PIC } };
const call = async (token, body = BODY, method = "POST") => { writes = []; const res = { setHeader() {}, end(b) { this.body = b; } }; said = ""; await api({ method, headers: { authorization: "Bearer " + token }, body }, res); said = res.body; return res.statusCode; };

test("only this repository's own merge to main can save", async () => {
  assert.equal(await call(sign(OK)), 200);
  for (const bad of [{ repository_id: "1" }, { ref: "refs/heads/x" }, { event_name: "pull_request" }, { aud: "other" }, { iss: "https://evil" }, { exp: now - 5 }, { workflow_ref: "DossaniParadise/DPM-LeadMi/.github/workflows/other.yml@refs/heads/main" }]) { assert.equal(await call(sign({ ...OK, ...bad })), 401, JSON.stringify(bad)); assert.equal(writes.length, 0); }
  assert.equal(await call(sign(OK, B)), 401, "signed by someone else"); assert.equal(await call(sign(OK, A, { alg: "none", kid: "k1" })), 401);
  for (const t of ["", "x", "a.b.c"]) assert.equal(await call(t), 401);
  assert.equal(await call(sign(OK), BODY, "GET"), 405);
  assert.equal(await call("", null, "OPTIONS"), 204, "the page is on another address"); assert.equal(said, undefined); assert.equal(writes.length, 0);
});
test("it writes only to versions, only this version's fields, pictures first", async () => {
  await call(sign(OK), { entry: { ...BODY.entry, evil: "x" }, pics: { 300: PIC, "300s": PIC } });
  assert.deepEqual(writes.map(w => w.url.match(/documents\/([^?]*)/)[1]), ["versions/300", "versions/300s", "versions/index"]);
  const f = writes[2].body.fields.list.mapValue.fields["300"].mapValue.fields; assert.equal(f.also.stringValue, "300s"); assert.equal(f.evil, undefined);
  assert.equal(f.box.arrayValue.values[0].mapValue.fields.width.doubleValue, 3.5);
  assert.match(writes[2].url, /fieldPaths=list\.`300`$/, "the other versions stay");
});
test("which versions are saved: numbers only, and only for our own merge", async () => {
  assert.equal(await call(sign({ ...OK, ref: "refs/heads/x" }), { have: true }), 401);
  assert.equal(await call(sign(OK), { have: true }), 200); assert.deepEqual(JSON.parse(said), { have: [] });
  INDEX = { fields: { list: { mapValue: { fields: { 66: { mapValue: { fields: { v: { integerValue: "66" } } } }, 58: { mapValue: { fields: { v: { integerValue: "58" }, problem: { stringValue: "private" }, box: { arrayValue: { values: [{ mapValue: { fields: { left: { doubleValue: 1.5 } } } }] } } } } } } } } } };
  await call(sign(OK), { have: true }); assert.deepEqual(JSON.parse(said), { have: [58, 66] }); assert.equal(writes.length, 0);
});
test("only itsupport@'s own sign-in reads the slideshow", async () => {
  const ID = { aud: "demo", iss: "https://securetoken.google.com/demo", exp: now + 300, lmEmail: "itsupport@dossaniparadise.com", lmRole: "admin" }, g = { alg: "RS256", kid: "g1" }, tok = c => sign({ ...ID, ...c }, A, g);
  assert.equal(await call("", { idToken: tok({}) }), 200); assert.deepEqual(JSON.parse(said).list.map(x => x.v), [58, 66]); assert.deepEqual(JSON.parse(said).list[0].box, [{ left: 1.5 }]);
  assert.equal(await call("", { idToken: tok({}), picture: "300" }), 200); assert.equal(JSON.parse(said).img, PIC);
  assert.equal(await call("", { idToken: tok({}), picture: "../config/admins" }), 400);
  for (const t of [tok({ lmEmail: "boss@dossaniparadise.com" }), tok({ lmEmail: undefined, email: "itsupport@dossaniparadise.com" }), tok({ aud: "other" }), tok({ exp: now - 5 }), sign(ID, B, g), sign(OK), "x"]) for (const picture of [undefined, "300"]) { assert.equal(await call("", { idToken: t, picture }), 401); assert.doesNotMatch(said, /list|img/); }
  assert.equal(writes.length, 0); INDEX = null;
});
test("anything that isn't a version is refused", async () => {
  for (const b of [null, {}, { entry: { v: "300" }, pics: BODY.pics }, { entry: BODY.entry, pics: { index: PIC } }, { entry: BODY.entry, pics: { 300: "https://x/y.png" } }, { entry: BODY.entry, pics: { "300s": PIC } }, { entry: BODY.entry, pics: { 300: PIC + "A".repeat(800000) } }]) { assert.equal(await call(sign(OK), b), 400); assert.equal(writes.length, 0); }
});
test("Problem and Fix come from the pull request, and are blank when it has none", () => {
  const load = Module._load; Module._load = function (n, ...a) { return n === "playwright" ? {} : load.call(this, n, ...a); };   // not installed for tests
  const { line } = require("../tools/versions/picture.js"), words = require("../tools/versions/words.json"); Module._load = load;
  const b = "<!-- x -->\n_Requested by A_\n\n**Problem:** Rows ran off\nthe side.\n**Fix:** They wrap.\n\n## What\n- Problem solved";
  assert.equal(line(b, "Problem"), "Rows ran off the side."); assert.equal(line(b, "Fix"), "They wrap."); assert.equal(line("Fixes things. The problem: none", "Problem"), "");
  for (const [v, w] of Object.entries(words)) assert.ok(w.length === 3 && w.every(x => typeof x === "string") && w[0] && w[2], "words for v" + v);
});
