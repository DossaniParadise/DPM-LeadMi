const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const SA = { project_id: "dpm-trainmi", client_email: "sa@dpm-trainmi.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) };
process.env.LEADMI_SERVICE_ACCOUNT = JSON.stringify(SA);
process.env.POSTMARK_TOKEN = "pm-test";

const MASTER = {
  admins: { a: { email: "itsupport@dossaniparadise.com", tier: "overwatch", name: "itsupport" }, cfg: { updatedAt: 1 } },
  vps: { v1: { email: "Pat@dossaniparadise.com", name: "Pat Lee" } },
  directors: { d1: { email: "bert@dossaniparadise.com", name: "Bert Guerra" } },
  areaCoaches: { c1: { email: "cee@dossaniparadise.com", name: "Cee", assignedDirectorId: "d1" }, c2: { email: "dee@dossaniparadise.com", name: "Dee" } },
  restaurants: { r1: { email: "bk1@dossaniparadise.com", division: "bk", storeName: "Burger King Plano", storeNumber: "00101", assignedAreaCoachIds: ["c1"] },
    r3: { email: "bk2@dossaniparadise.com", division: "bk", storeName: "Burger King #102 Sunnyvale", assignedAreaCoachId: "c1" },
    r4: { email: "bk3@dossaniparadise.com", division: "bk", storeName: "Burger King Nash", storeNumber: "103", assignedAreaCoachIds: { a: "c2" } },
    r5: { email: "bk4@dossaniparadise.com", division: "bk", storeName: "Burger King Hope", storeNumber: "104", assignedDirectorId: "d1" }, r2: { email: "cw@dossaniparadise.com", division: "carwash" } },
};

const S = v => ({ stringValue: v }), db = {   // the rest of the fake database, as Firestore's REST API returns it
  "config/app": { fields: { storeAliases: { mapValue: { fields: { "900": S("102") } } }, editPassword: S("secret"), warnDays: { integerValue: "30" }, certs: { mapValue: { fields: {} } } } },
  "employees/ee_A8G3": { fields: { name: S("O'Brien Ruiz, Ana"), storeNum: S("900"), pos: S("TM"), phone: S("555"), notes: { arrayValue: { values: [S("private")] } }, talent: { mapValue: { fields: { level: S("high") } } }, certs: { mapValue: { fields: { food_handler: { mapValue: { fields: { expiresAt: S("2027-01-01") } } } } } } } },
  "employees/ee_GONE": { fields: { name: S("Ana Ruiz"), storeNum: S("101"), status: S("T") } },
};
const idKey = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const docs = {}, mails = []; let saves = 0;
global.fetch = async (url, opt = {}) => {
  const j = (status, body) => ({ ok: status < 300, status, json: async () => body });
  if (url.includes("dpm-alignment")) return j(200, MASTER);
  if (url.includes("oauth2.googleapis.com")) return j(200, { access_token: "at", expires_in: 3600 });
  if (url.includes("securetoken@system")) return j(200, { k1: idKey.publicKey.export({ type: "spki", format: "pem" }) });
  if (url.endsWith("/documents:commit")) {   // like Firestore, refuses a save over a record that isn't the one named
    const { update, currentDocument: want } = JSON.parse(opt.body).writes[0], id = update.name.split("/").pop(), had = docs[id];
    if (want.exists === false ? had : !had || had.updateTime !== want.updateTime) return j(want.exists === false ? 409 : 400, { error: { status: want.exists === false ? "ALREADY_EXISTS" : "FAILED_PRECONDITION" } });
    docs[id] = { fields: update.fields, updateTime: "t" + ++saves }; return j(200, { writeResults: [{ updateTime: docs[id].updateTime }] });
  }
  if (url.endsWith(":runQuery")) return j(200, [{ readTime: "x" }]);
  if (url.includes("firestore.googleapis.com") && !url.includes("/login_codes/")) { const d = db[url.split("/documents/")[1]]; return d ? j(200, d) : j(404, {}); }
  if (url.includes("firestore.googleapis.com")) {
    return docs[url.split("/").pop()] ? j(200, docs[url.split("/").pop()]) : j(404, {});
  }
  if (url.includes("postmarkapp")) { mails.push(JSON.parse(opt.body)); return j(200, { ErrorCode: 0 }); }
  throw new Error("unexpected " + url);
};
const handler = require("../api/leadmi-login.js");
const call = body => new Promise(done => {
  const res = { code: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { done({ code: this.code, body: b }); }, end() { done({ code: this.code }); } };
  handler({ method: "POST", body }, res);
});

test("roles follow LeadMi's order", () => {
  const r = e => handler._t.roleFor(MASTER, e);
  assert.equal(r("itsupport@dossaniparadise.com"), "admin");
  assert.equal(r("pat@dossaniparadise.com"), "support");
  assert.equal(r("bert@dossaniparadise.com"), "director");
  assert.equal(r("cee@dossaniparadise.com"), "coach");
  assert.equal(r("bk1@dossaniparadise.com"), "manager");
  assert.equal(r("cw@dossaniparadise.com"), null);
  assert.equal(r("nobody@x.com"), null);
});

test("Settings → Admins ticks decide who is an admin", async () => {
  const M = Object.assign({}, MASTER, { admins: Object.assign({}, MASTER.admins, { r: { email: "rahim@dossaniparadise.com", tier: "overwatch" }, x: { email: "only@dossaniparadise.com", tier: "overwatch" } }),
    vps: Object.assign({}, MASTER.vps, { v2: { email: "Rahim@dossaniparadise.com" } }), areaCoaches: Object.assign({}, MASTER.areaCoaches, { c9: { email: "Claudia@dossaniparadise.com" } }) });
  const r = (e, on) => handler._t.roleFor(M, e, on);
  assert.equal(r("Claudia@dossaniparadise.com"), "admin");
  assert.equal(r("claudia@dossaniparadise.com", { "claudia@dossaniparadise.com": false }), "coach");
  assert.equal(handler._t.roleFor(MASTER, "claudia@dossaniparadise.com", {}), "admin", "doesn't depend on FindMi");
  assert.equal(r("left@dossaniparadise.com", { "left@dossaniparadise.com": true }), null, "a tick doesn't outlive FindMi");
  assert.equal(r("only@dossaniparadise.com"), null, "FindMi's admins list doesn't count");
  assert.equal(r("cee@dossaniparadise.com", { "cee@dossaniparadise.com": true }), "admin");
  assert.equal(r("rahim@dossaniparadise.com"), "admin");
  assert.equal(r("rahim@dossaniparadise.com", { "rahim@dossaniparadise.com": false }), "support");
  assert.equal(r("only@dossaniparadise.com", { "only@dossaniparadise.com": false }), null);
  assert.equal(r("itsupport@dossaniparadise.com", { "itsupport@dossaniparadise.com": false }), "admin", "can't be locked out");
  // and the list is read from the database when access is renewed
  db["config/admins"] = { fields: { on: { mapValue: { fields: { "dee@dossaniparadise.com": { booleanValue: true } } } } } };
  const on = await call({ action: "refresh", idToken: idToken({ lmEmail: "dee@dossaniparadise.com", lmRole: "coach" }) });
  db["config/admins"].fields.on.mapValue.fields["dee@dossaniparadise.com"].booleanValue = false;
  const off = await call({ action: "refresh", idToken: idToken({ lmEmail: "dee@dossaniparadise.com", lmRole: "admin" }) });
  delete db["config/admins"];
  assert.equal(on.body.role, "admin"); assert.equal(off.body.role, "coach");
});

test("each admin gets the stores set for them", async () => {
  const kept = MASTER.restaurants, t = handler._t;
  MASTER.restaurants = Object.assign({}, kept, { c1: { division: "cstore", storeName: "Paradise Quick Stop #01", storeNumber: "#01" }, c2: { division: "cstore", storeName: "Paradise Quick Stop #02", storeNumber: "#02" },
    c3: { division: "cstore", storeName: "Scarborough Travel Stop", storeNumber: "STS" }, gone: { division: "cstore", storeName: "Nashville Store", storeNumber: "NVS" }, w1: { division: "carwash", storeName: "Paradise Car Wash", storeNumber: "#01" }, s1: { division: "subway", storeName: "Subway", storeNumber: "22411" } });
  assert.equal(t.adminScope("Claudia@dossaniparadise.com"), "bk"); assert.equal(t.adminScope("rahim@dossaniparadise.com", {}), "cstore");
  assert.equal(t.adminScope("rahim@dossaniparadise.com", { "rahim@dossaniparadise.com": "all" }), "all");
  assert.equal(t.adminScope("itsupport@dossaniparadise.com", { "itsupport@dossaniparadise.com": "bk" }), "all", "can't be limited");
  for (const s of [undefined, "everything", "constructor"]) assert.equal(t.adminScope("dee@dossaniparadise.com", { "dee@dossaniparadise.com": s }), "bk", "never opens every store by mistake");
  const signIn = async e => claimsOf((await call({ action: "refresh", idToken: idToken({ lmEmail: e }) })).body.token);
  const it = await signIn("itsupport@dossaniparadise.com"), cl = await signIn("claudia@dossaniparadise.com"), ra = await signIn("rahim@dossaniparadise.com");
  assert.deepEqual([it.lmScope, it.lmStores], ["all", undefined]);
  assert.deepEqual([cl.lmRole, cl.lmScope, cl.lmStores], ["admin", "bk", ["101", "102", "103", "104", "900", ""]]);
  assert.deepEqual([ra.lmRole, ra.lmScope, ra.lmStores], ["admin", "cstore", ["PCW01", "PQS01", "PQS02", "STS"]], "codes, so C-store #01 is never car wash #01");
  assert.equal((await signIn("cee@dossaniparadise.com")).lmScope, undefined);
  db["config/admins"] = { fields: { scope: { mapValue: { fields: { "claudia@dossaniparadise.com": { stringValue: "cstore" } } } } } };
  assert.deepEqual((await signIn("claudia@dossaniparadise.com")).lmStores, ["PCW01", "PQS01", "PQS02", "STS"]);
  // a District Manager's C-stores come along by code; nobody else's do
  MASTER.restaurants.c1.assignedAreaCoachIds = ["c1"];
  const dm = t.storesFor(MASTER, MASTER.areaCoaches.c1.email, "coach");
  assert.ok(dm.includes("PQS01") && !dm.includes("PQS02") && !dm.includes("1"));
  delete db["config/admins"]; MASTER.restaurants = kept;
  // sixty stores still fit in one sign-in token
  const many = Array.from({ length: 60 }, (_, i) => String(20000 + i)); t.customToken(SA, "claudia@dossaniparadise.com", "admin", many.concat(""), "bk");
});

test("only company addresses, whatever FindMi says", async () => {
  const bad = ["me@evil.com", "me@dossaniparadise.com.evil.com", "me@evildossaniparadise.com", "me@x.dossaniparadise.com", "me@dossaniparadise.co", "me@evil.com,me@dossaniparadise.com", "<me@evil.com>me@dossaniparadise.com", "me@dossaniparadise.com\n", "me@dossanipara\u0501ise.com"];
  const kept = MASTER.vps, sent = mails.length;
  MASTER.vps = Object.assign({}, kept, Object.fromEntries(bad.map((email, i) => ["b" + i, { email }])));
  for (const e of bad.filter(x => x === x.trim())) {
    assert.equal(handler._t.roleFor(MASTER, e, { [e]: true }), null, e);
    assert.equal((await call({ action: "send", email: e })).code, 404, e);
    assert.equal((await call({ action: "refresh", idToken: idToken({ lmEmail: e, lmRole: "admin" }) })).code, 401, e);
  }
  assert.equal(mails.length, sent);
  MASTER.vps = kept;
});

test("status, send, wrong code, right code, one use", async () => {
  assert.deepEqual((await call({ action: "status" })).body.ready, true);
  assert.equal((await call({ action: "send", email: "nobody@x.com" })).code, 404);
  const s = await call({ action: "send", email: " Bert@DossaniParadise.com " });
  assert.equal(s.code, 200);
  assert.equal(mails.length, 1);
  const code = mails[0].Subject.slice(0, 6);
  assert.match(code, /^\d{6}$/);
  assert.equal(mails[0].To, "bert@dossaniparadise.com");
  assert.ok(!JSON.stringify(docs).includes('"' + code + '"'), "code itself is not stored");
  assert.equal((await call({ action: "send", email: "bert@dossaniparadise.com" })).code, 429, "resend too soon");
  const wrong = await call({ action: "verify", email: "bert@dossaniparadise.com", code: code === "000000" ? "111111" : "000000" });
  assert.equal(wrong.code, 400); assert.match(wrong.body.message, /4 tries left/);
  const ok = await call({ action: "verify", email: "bert@dossaniparadise.com", code });
  assert.equal(ok.code, 200); assert.equal(ok.body.role, "director");
  const [h, p, sig] = ok.body.token.split(".");
  assert.ok(crypto.verify("RSA-SHA256", Buffer.from(h + "." + p), publicKey, Buffer.from(sig, "base64url")));
  const payload = JSON.parse(Buffer.from(p, "base64url"));
  assert.equal(payload.claims.lmEmail, "bert@dossaniparadise.com");
  assert.equal(payload.claims.lmRole, "director");
  assert.deepEqual(payload.claims.lmStores, ["101", "102", "104", "900", ""]);
  assert.ok(Math.abs(payload.claims.lmExp - Date.now() / 1000 - 24 * 3600) < 60);
  assert.equal(payload.aud, "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit");
  assert.equal((await call({ action: "verify", email: "bert@dossaniparadise.com", code })).code, 400, "code is one use");
});

test("five wrong tries burn the code", async () => {
  // wait out the resend gap by clearing the send history
  for (const k in docs) delete docs[k];
  await call({ action: "send", email: "cee@dossaniparadise.com" });
  const code = mails[mails.length - 1].Subject.slice(0, 6), bad = code === "123456" ? "654321" : "123456";
  for (let i = 0; i < 5; i++) await call({ action: "verify", email: "cee@dossaniparadise.com", code: bad });
  const r = await call({ action: "verify", email: "cee@dossaniparadise.com", code });
  assert.equal(r.code, 400); assert.equal(r.body.error, "tries");
});

test("the limits hold for requests that arrive together", async () => {
  for (const k in docs) delete docs[k];
  const email = "cee@dossaniparadise.com", before = mails.length;
  const sent = await Promise.all(Array.from({ length: 10 }, () => call({ action: "send", email })));
  assert.equal(sent.filter(r => r.code === 200).length, 1); assert.equal(mails.length, before + 1);
  const code = mails[mails.length - 1].Subject.slice(0, 6), bad = i => String((Number(code) + 1 + i) % 1e6).padStart(6, "0");
  const r = await Promise.all(Array.from({ length: 50 }, (_, i) => call({ action: "verify", email, code: bad(i) })));
  assert.ok(r.filter(x => x.body.error === "wrong").length <= 5);
  assert.ok(r.every(x => x.code === 400 || x.code === 429));
  for (let i = 0; i < 5; i++) await call({ action: "verify", email, code: bad(i) });
  assert.equal((await call({ action: "verify", email, code })).body.error, "tries");
  // the right code, sent twice at once, signs in once
  for (const k in docs) delete docs[k];
  await call({ action: "send", email });
  const c2 = mails[mails.length - 1].Subject.slice(0, 6), two = await Promise.all([1, 2].map(() => call({ action: "verify", email, code: c2 })));
  assert.equal(two.filter(x => x.code === 200).length, 1);
});

test("service-account key survives pasting", () => {
  const handlerPath = require.resolve("../api/leadmi-login.js");
  const json = JSON.stringify(SA, null, 2);
  const variants = {
    plain: json,
    oneLine: JSON.stringify(SA),
    quoted: "'" + json + "'",
    base64: Buffer.from(json).toString("base64"),
    realNewlinesInKey: json.replace(/\\n/g, "\n"),
    spacesForNewlines: JSON.stringify(SA).replace(/\\n/g, " "),
  };
  for (const [name, v] of Object.entries(variants)) {
    process.env.LEADMI_SERVICE_ACCOUNT = v;
    delete require.cache[handlerPath];
    const h = require(handlerPath);
    const tok = h._t.customToken(h._t.serviceAccount(), "a@b.com", "admin");
    const [hd, p, sig] = tok.split(".");
    assert.ok(crypto.verify("RSA-SHA256", Buffer.from(hd + "." + p), publicKey, Buffer.from(sig, "base64url")), name);
  }
  process.env.LEADMI_SERVICE_ACCOUNT = "C:\\Users\\me\\Downloads\\key.json";
  delete require.cache[handlerPath];
  const h = require(handlerPath);
  assert.equal(h._t.serviceAccount(), null);
  assert.match(h._t.problem(), /missing/);
  process.env.LEADMI_SERVICE_ACCOUNT = JSON.stringify(SA);
});

test("stores follow FindMi and the Settings aliases", () => {
  const st = (e, r, a) => handler._t.storesFor(MASTER, e, r, a);
  assert.deepEqual(st("bk1@dossaniparadise.com", "manager"), ["101"]);
  assert.deepEqual(st("bk2@dossaniparadise.com", "manager", { "0900": "102" }), ["0900", "102", "900"]);
  assert.deepEqual(st("cee@dossaniparadise.com", "coach"), ["101", "102", ""]);
  assert.deepEqual(st("dee@dossaniparadise.com", "coach"), ["103", ""]);
  const M = Object.assign({}, MASTER, { restaurants: Object.assign({}, MASTER.restaurants, { c5: { email: "PQS5@dossaniparadise.com", division: "cstore", storeName: "Paradise Quick Stop #05", storeNumber: "#05" }, x: { email: "odd@dossaniparadise.com", division: "cstore", storeName: "No number" } }) });
  assert.equal(handler._t.roleFor(M, "pqs5@dossaniparadise.com"), "manager");
  assert.deepEqual(handler._t.storesFor(M, "pqs5@dossaniparadise.com", "manager", { "0900": "5" }), ["PQS05"], "a C-store's GM gets that one code");
  assert.equal(handler._t.roleFor(M, "odd@dossaniparadise.com"), null, "a C-store without a code can't sign in");
  for (const r of ["admin", "support", "viewer"]) assert.equal(st("itsupport@dossaniparadise.com", r), null);
});

const idToken = (claims, { key = idKey.privateKey, kid = "k1", alg = "RS256" } = {}) => {
  const now = Math.floor(Date.now() / 1000), b = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  const h = b({ alg, kid }) + "." + b(Object.assign({ aud: "dpm-trainmi", iss: "https://securetoken.google.com/dpm-trainmi", iat: now, exp: now + 3600 }, claims));
  return h + "." + crypto.createSign("RSA-SHA256").update(h).sign(key).toString("base64url");
};
const claimsOf = t => JSON.parse(Buffer.from(t.split(".")[1], "base64url")).claims;

test("refresh re-checks FindMi and only trusts Google-signed tokens", async () => {
  const ok = await call({ action: "refresh", idToken: idToken({ lmEmail: "cee@dossaniparadise.com", lmRole: "admin", lmStores: ["999"] }) });
  assert.equal(ok.code, 200);
  assert.equal(claimsOf(ok.body.token).lmRole, "coach");   // from FindMi, not from the old token
  assert.deepEqual(claimsOf(ok.body.token).lmStores, ["101", "102", "900", ""]);
  const who = { lmEmail: "itsupport@dossaniparadise.com" };
  for (const t of ["", "a.b.c", idToken(who, { key: privateKey }), idToken(who, { kid: "k9" }), idToken(who, { kid: "constructor" }), idToken(who, { alg: "none" }), idToken(Object.assign({ aud: "other" }, who)), idToken(Object.assign({ exp: 1 }, who)), idToken({ email: "itsupport@dossaniparadise.com" }), idToken({ lmEmail: "left@dossaniparadise.com" })])
    assert.equal((await call({ action: "refresh", idToken: t })).code, 401, t.slice(0, 40));
});

test("the crew certificate lookup is gone", async () => {
  const r = await call({ action: "self", last: "Ruiz", code: "A8G3", store: "102" });
  assert.notEqual(r.code, 200); assert.ok(!/Ruiz|certs/.test(JSON.stringify(r.body)));
});
