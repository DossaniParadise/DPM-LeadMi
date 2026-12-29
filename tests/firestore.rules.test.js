/* Checks firestore.rules against the Firestore emulator with made-up data. Never touches the live database.
   Needs Java and, once, somewhere outside this repo: npm i firebase-tools @firebase/rules-unit-testing firebase
   Then: NODE_PATH=<that folder>/node_modules npx firebase emulators:exec --only firestore --project demo-leadmi \
           "node --test tests/firestore.rules.test.js" */
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, collection, query, where, writeBatch, arrayUnion, deleteField, getAggregateFromServer, count, sum } = require("firebase/firestore");

let env;
const soon = () => Math.floor(Date.now() / 1000) + 3600;
const as = (role, stores, over) => env.authenticatedContext("u_" + role, Object.assign({ lmRole: role, lmEmail: role + "@x.com", lmExp: soon() }, stores ? { lmStores: stores } : {}, over)).firestore();
const gm = o => as("manager", ["101"], o), dm = o => as("coach", ["", "101", "102"], o), DO = () => as("director", ["", "101", "102", "103"]);
const admin = () => as("admin", null, { lmScope: "all" }), bk = o => as("admin", ["101", "102", ""], Object.assign({ lmScope: "bk", lmEmail: "bk@x.com" }, o)), cs = () => as("admin", ["1", "2"], { lmScope: "cstore", lmEmail: "cs@x.com" }), support = () => as("support"), nobody = () => env.unauthenticatedContext().firestore();
const EDITORS = { "coach@x.com": true, "support@x.com": true };
const SCOPED = { employees: "storeNum", bench: "fmStore", labor_days: "store", labor_people: "store", labor_pay_store: "store", labor_hr_store: "store", labor_cost_store: "store", labor_roster_store: "store", talent_manager: "storeNum" };
const SALES = ["sales_hourly", "sales_daily", "labor_variance"];

test.before(async () => {
  env = await initializeTestEnvironment({ projectId: "demo-leadmi", firestore: { rules: fs.readFileSync(path.join(__dirname, "../firestore.rules"), "utf8") } });
});
test.after(() => env.cleanup());
test.beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore(), b = writeBatch(db);
    for (const [col, f] of Object.entries(SCOPED)) for (const s of ["101", "102", "103"]) b.set(doc(db, col, "d" + s), { [f]: s, month: "2026-12", updatedAt: 5 });
    b.set(doc(db, "employees", "corp"), { storeNum: "", name: "A DM", updatedAt: 5 });
    b.set(doc(db, "employees", "nostore"), { name: "No store field", updatedAt: 5 });
    b.set(doc(db, "bench", "nostore"), { code: "R", updatedAt: 5 });
    for (const col of SALES) for (const s of ["101", "102", "103"]) b.set(doc(db, col, s + "_2026-12"), { t: 1 });
    b.set(doc(db, "config", "app"), { editors: EDITORS });
    for (const id of ["auth", "findmi_snapshot", "sync", "sales_index", "labor_guide"]) b.set(doc(db, "config", id), { a: 1 });
    for (const [col, id] of [["labor_payroll", "p"], ["labor_hr", "roster"], ["labor_imports", "1"], ["sales_imports", "1"], ["login_codes", "x"]]) b.set(doc(db, col, id), { a: 1, updatedAt: 5 });
    await b.commit();
  });
});

test("not signed in, not a LeadMi token, or lapsed: nothing", async () => {
  const lapsed = gm({ lmExp: Math.floor(Date.now() / 1000) - 5 }), other = env.authenticatedContext("z", { email: "itsupport@dossaniparadise.com" }).firestore();
  for (const db of [nobody(), other, lapsed]) {
    for (const col of [...Object.keys(SCOPED), ...SALES, "labor_payroll", "labor_hr", "labor_imports", "sales_imports", "config", "login_codes"]) await assertFails(getDocs(collection(db, col)));
    for (const id of ["app", "auth", "sync"]) await assertFails(getDoc(doc(db, "config", id)));
    await assertFails(getDoc(doc(db, "employees", "d101")));
    await assertFails(setDoc(doc(db, "employees", "new"), { storeNum: "101" }));
  }
  const old = as("admin", null, { lmScope: "all", lmExp: 1 });
  await assertFails(getDocs(collection(old, "employees")));
});

test("each person reads their own stores and no others", async () => {
  for (const [db, mine, not] of [[gm(), ["101"], ["102", "103"]], [dm(), ["101", "102"], ["103"]], [DO(), ["101", "102", "103"], []]]) {
    for (const [col, f] of Object.entries(SCOPED)) {
      if (col === "labor_cost_store" && mine.length === 1) { await assertFails(getDocs(query(collection(db, col), where(f, "in", mine)))); await assertFails(getDoc(doc(db, col, "d101"))); continue; }   // average pay per hour: DMs and up
      // the queries fsync.js makes
      const ok = await assertSucceeds(getDocs(query(collection(db, col), where(f, "in", mine))));
      if (ok.size !== mine.length) throw new Error(col + " returned " + ok.size);
      await assertSucceeds(getDocs(query(collection(db, col), where(f, "in", mine), where("updatedAt", ">", 1))));
      await assertSucceeds(getDocs(query(collection(db, col), where(f, "in", mine), where("month", "==", "2026-12"))));
      await assertFails(getDocs(collection(db, col)));
      await assertFails(getDocs(query(collection(db, col), where("updatedAt", ">", 1))));
      for (const s of not) {
        await assertFails(getDoc(doc(db, col, "d" + s)));
        await assertFails(getDocs(query(collection(db, col), where(f, "in", mine.concat(s)))));
        await assertFails(getDocs(query(collection(db, col), where(f, "==", s))));
      }
    }
    for (const col of SALES) {
      for (const s of mine) await assertSucceeds(getDoc(doc(db, col, s + "_2026-12")));
      await assertSucceeds(getDoc(doc(db, col, mine[0] + "_1999-01")));   // a month that isn't there
      for (const s of not) await assertFails(getDoc(doc(db, col, s + "_2026-12")));
    }
    for (const [col, id] of [["labor_payroll", "p"], ["labor_hr", "roster"], ["sales_imports", "1"], ["config", "auth"], ["config", "findmi_snapshot"], ["login_codes", "x"]]) await assertFails(getDoc(doc(db, col, id)));
    for (const id of ["app", "sync", "sales_index", "labor_guide"]) await assertSucceeds(getDoc(doc(db, "config", id)));
    await assertSucceeds(getDocs(collection(db, "labor_imports")));
  }
});

test("records with no store: DMs and DOs, not store logins", async () => {
  await assertSucceeds(getDocs(query(collection(dm(), "employees"), where("storeNum", "in", ["", "101", "102"]))));
  await assertFails(getDocs(query(collection(gm(), "employees"), where("storeNum", "in", ["", "101"]))));
  await assertFails(getDoc(doc(gm(), "employees", "corp")));
});

test("admins and the office read every store", async () => {
  for (const db of [admin(), support(), as("viewer")]) {
    for (const col of [...Object.keys(SCOPED), ...SALES, "labor_imports", "talent_coach", "talent_director", "talent_admin"]) await assertSucceeds(getDocs(collection(db, col)));
    await assertSucceeds(getDocs(query(collection(db, "employees"), where("updatedAt", ">", 1))));
    await assertFails(getDoc(doc(db, "login_codes", "x")));
  }
  await assertSucceeds(getDoc(doc(admin(), "labor_hr", "roster")));
  await assertSucceeds(getDocs(collection(admin(), "labor_payroll")));
  for (const id of ["roster", "old_rates"]) await assertFails(getDoc(doc(support(), "labor_hr", id)));
  await assertFails(getDocs(collection(support(), "labor_payroll")));   // pay is for admins only
});

test("editing: ticked editors in their own stores, admins everywhere, nobody else", async () => {
  const add = (db, s) => setDoc(doc(db, "employees", "new" + s), { storeNum: s });
  await assertFails(add(gm(), "101"));                                             // not ticked
  await assertFails(updateDoc(doc(gm(), "employees", "d101"), { name: "x" }));
  await assertFails(setDoc(doc(gm(), "bench", "d101"), { fmStore: "101", code: "R" }, { merge: true }));
  await assertFails(add(as("viewer"), "101"));
  await assertSucceeds(add(dm(), "101"));
  await assertSucceeds(updateDoc(doc(dm(), "employees", "d102"), { name: "x" }));
  await assertSucceeds(setDoc(doc(dm(), "bench", "d101"), { fmStore: "101", code: "R" }, { merge: true }));
  await assertSucceeds(setDoc(doc(dm(), "bench", "fresh"), { fmStore: "102", code: "R" }, { merge: true }));
  await assertSucceeds(deleteDoc(doc(dm(), "bench", "d102")));
  await assertSucceeds(setDoc(doc(dm(), "config", "sync"), { moved: { bench: 1 } }, { merge: true }));
  await assertFails(add(dm(), "103"));
  await assertFails(updateDoc(doc(dm(), "employees", "d103"), { storeNum: "101" }));   // can't pull someone in
  await assertFails(updateDoc(doc(dm(), "employees", "d101"), { storeNum: "103" }));   // or push them out
  await assertFails(deleteDoc(doc(dm(), "employees", "d103")));
  await assertSucceeds(updateDoc(doc(support(), "employees", "d103"), { name: "x" }));
  await assertSucceeds(updateDoc(doc(admin(), "employees", "nostore"), { name: "x" }));
  await assertSucceeds(setDoc(doc(admin(), "bench", "nostore"), { fmStore: "103" }, { merge: true }));
});

test("high potential: GMs, DMs and Directors flag people below them at their own stores, and change nothing else", async () => {
  const flag = (role, on, lvl, o) => Object.assign({ hipo: on, hipoBy: role + "@x.com", hipoName: "Someone", hipoAt: Date.now(), hipoLvl: lvl, updatedAt: Date.now() }, o);
  const dmNE = () => as("coach", ["", "101", "102"], { lmEmail: "dm2@x.com" });   // a DM who isn't a ticked editor
  await assertSucceeds(setDoc(doc(gm(), "bench", "d101"), flag("manager", true, "agm"), { merge: true }));
  await assertSucceeds(setDoc(doc(gm(), "bench", "d101"), flag("manager", false, "agm"), { merge: true }));
  await assertSucceeds(setDoc(doc(gm(), "bench", "crew1"), flag("manager", true, "tm", { fmStore: "101", name: "Crew One", role: "Crew" })));
  await assertFails(setDoc(doc(gm(), "bench", "gm1"), flag("manager", true, "gm", { fmStore: "101", name: "The GM", role: "Mgmt Salary" })));   // not the GM
  await assertFails(setDoc(doc(gm(), "bench", "d102"), flag("manager", true, "tm"), { merge: true }));                // not another store
  await assertFails(setDoc(doc(gm(), "bench", "d101"), flag("manager", true, "tm", { code: "R" }), { merge: true }));  // nothing but the flag
  await assertFails(setDoc(doc(gm(), "bench", "d101"), flag("manager", true, "tm", { hipoBy: "someone@else.com" }), { merge: true }));   // signed by themselves
  await assertFails(setDoc(doc(gm(), "bench", "new101"), flag("manager", true, "tm", { fmStore: "101", slot: "gm" })));
  await assertSucceeds(setDoc(doc(dmNE(), "bench", "gm1"), flag("coach", true, "gm", { hipoBy: "dm2@x.com", fmStore: "101", name: "The GM", role: "Mgmt Salary" })));   // a DM can flag the GM
  await assertFails(setDoc(doc(gm(), "bench", "gm1"), flag("manager", false, "agm"), { merge: true }));               // and a GM can't undo it by calling them an AGM
  await assertSucceeds(setDoc(doc(DO(), "bench", "d103"), flag("director", true, "gm"), { merge: true }));
  await assertFails(setDoc(doc(as("viewer"), "bench", "d101"), flag("viewer", true, "tm"), { merge: true }));
  await assertFails(setDoc(doc(dmNE(), "bench", "d101"), { code: "R" }, { merge: true }));                           // still not an editor
});

test("C-stores: a District Manager reads and flags people at their own C-stores only, and a C-store admin writes notes there", async () => {
  const cdm = as("coach", ["", "PQS05"], { lmEmail: "cdm@x.com" }), cad = as("admin", ["", "PQS05", "PQS06"], { lmScope: "cstore", lmEmail: "cadmin@x.com" }), who = { name: "A One", role: "Team Member" };
  const hp = { hipo: true, hipoBy: "cdm@x.com", hipoName: "Someone", hipoAt: Date.now(), hipoLvl: "tm", updatedAt: Date.now() };
  await assertSucceeds(setDoc(doc(cdm, "bench", "cs_PQS05_a-one"), { fmStore: "PQS05", ...who, ...hp }));
  await assertSucceeds(getDocs(query(collection(cdm, "bench"), where("fmStore", "in", ["PQS05"]))));
  await assertFails(setDoc(doc(cdm, "bench", "cs_PQS06_a-one"), { fmStore: "PQS06", ...who, ...hp }));
  await assertFails(setDoc(doc(cdm, "bench", "cs_PQS05_a-one"), { comments: "x" }, { merge: true }));   // not an editor
  await assertSucceeds(setDoc(doc(cad, "bench", "cs_PQS06_a-one"), { fmStore: "PQS06", ...who, comments: "x" }));
  const cgm = as("manager", ["PQS05"], { lmEmail: "cgm@x.com" });   // the store's own login
  await assertFails(getDoc(doc(cgm, "bench", "cs_PQS05_a-one"))); await assertFails(getDocs(query(collection(cgm, "bench"), where("fmStore", "in", ["PQS05"]))));
  await assertFails(setDoc(doc(cgm, "bench", "cs_PQS05_a-one"), { ...hp, hipoBy: "cgm@x.com" }, { merge: true })); await assertFails(setDoc(doc(cgm, "bench", "cs_PQS05_b-two"), { fmStore: "PQS05", ...who, ...hp, hipoBy: "cgm@x.com" }));
  await assertFails(setDoc(doc(cad, "bench", "d101"), { comments: "x" }, { merge: true }));   // not a Burger King
});
test("comments: each role reads and leaves them only on people below it, at its own stores, signed, in both divisions", async () => {
  let n = 0; const c = (by, store, o) => Object.assign({ eid: "e1", store, name: "Someone", text: "Good week", by, byName: "Someone", at: Date.now(), updatedAt: Date.now() }, o);
  const put = (db, col, by, store, o) => setDoc(doc(db, col, "c" + n++), c(by, store, o)), read = (db, col, L) => getDocs(query(collection(db, col), where("store", "in", L)));
  const who = (role, L, by) => ({ db: as(role, L, { lmEmail: by }), by, own: L.filter(Boolean)[0] }), COLS = ["comments", "comments_gm", "comments_dm", "comments_do"];
  for (const [mine, other] of [["101", "103"], ["PQS05", "PQS07"]]) {
    await env.withSecurityRulesDisabled(async x => { for (const col of COLS) await setDoc(doc(x.firestore(), col, "seed" + mine), c("z@x.com", mine)); });
    for (const [w, below] of [[who("manager", [mine], "g@x.com"), 1], [who("coach", ["", mine], "d2@x.com"), 2], [who("director", ["", mine], "o@x.com"), 3]]) {
      for (let i = 0; i < COLS.length; i++) {
        const may = i < below ? assertSucceeds : assertFails;
        await may(put(w.db, COLS[i], w.by, mine)); await may(read(w.db, COLS[i], [mine])); await may(getDoc(doc(w.db, COLS[i], "seed" + mine)));
        await may(getDocs(query(collection(w.db, COLS[i]), where("store", "in", [mine]), where("updatedAt", ">", 1))));
        await assertFails(put(w.db, COLS[i], w.by, other)); await assertFails(read(w.db, COLS[i], [other])); await assertFails(put(w.db, COLS[i], w.by, ""));
      }
      for (const o of [{ by: "z@x.com" }, { text: "" }, { text: "x".repeat(4001) }, { hipo: true }, { gm: true }]) await assertFails(put(w.db, "comments", w.by, mine, o));
    }
  }
  const ed = as("manager", ["101"], { lmEmail: "coach@x.com" }); await assertFails(put(ed, "comments_gm", "coach@x.com", "101")); await assertFails(read(ed, "comments_gm", ["101"]));   // a GM ticked as an editor
  await assertSucceeds(put(gm(), "comments", "manager@x.com", "101", { gm: false }));   // a tab from before
  for (const col of COLS) { await assertSucceeds(read(as("viewer"), col, ["101"])); await assertFails(put(as("viewer"), col, "viewer@x.com", "101")); await assertSucceeds(put(admin(), col, "admin@x.com", "101")); await assertSucceeds(read(bk(), col, ["101"])); await assertFails(read(bk(), col, ["103"])); }
  await assertFails(put(gm({ lmExp: 1 }), "comments", "manager@x.com", "101")); await assertFails(getDocs(collection(nobody(), "comments")));
});
test("comments: the writer or an editor takes one back, and nobody rewrites or deletes one", async () => {
  const seed = (id, by) => env.withSecurityRulesDisabled(x => setDoc(doc(x.firestore(), "comments", id), { eid: "e1", store: "101", text: "Hi", by, at: 1, updatedAt: 1 }));
  await seed("mine", "manager@x.com"); await seed("theirs", "dm2@x.com");
  const back = (db, id, o) => setDoc(doc(db, "comments", id), Object.assign({ gone: true, text: "", updatedAt: 2 }, o), { merge: true });
  await assertFails(back(gm(), "theirs")); await assertFails(back(gm(), "mine", { text: "New" })); await assertFails(back(gm(), "mine", { gone: false })); await assertFails(back(gm(), "mine", { store: "102" }));
  await assertFails(deleteDoc(doc(gm(), "comments", "mine"))); await assertSucceeds(back(gm(), "mine"));
  await assertSucceeds(back(dm(), "theirs"));   // a ticked editor
  await assertSucceeds(setDoc(doc(admin(), "comments_gm", "moved"), { eid: "e1", store: "101", text: "Hi", by: "", at: 0, updatedAt: 3 })); await assertSucceeds(deleteDoc(doc(admin(), "comments", "mine")));
});
test("not right now: DMs and Directors, not GMs, switch a could-move-up flag at their own stores, and change nothing else", async () => {
  const mu = (email, no, o) => Object.assign({ moveUpNo: no, moveUpBy: email, moveUpName: "Someone", moveUpAt: Date.now(), updatedAt: Date.now() }, o);
  const dmNE = () => as("coach", ["", "101", "102"], { lmEmail: "dm2@x.com" });
  await assertFails(setDoc(doc(gm(), "bench", "d101"), mu("manager@x.com", true), { merge: true }));   // promotions aren't for GMs
  await assertFails(setDoc(doc(gm(), "bench", "mu1"), mu("manager@x.com", true, { fmStore: "101", name: "Crew One", role: "Crew" })));
  await assertSucceeds(setDoc(doc(dmNE(), "bench", "d101"), mu("dm2@x.com", true), { merge: true }));
  await assertSucceeds(setDoc(doc(dmNE(), "bench", "d101"), mu("dm2@x.com", false), { merge: true }));
  await assertSucceeds(setDoc(doc(dmNE(), "bench", "mu1"), mu("dm2@x.com", true, { fmStore: "101", name: "Crew One", role: "Crew" })));
  await assertSucceeds(setDoc(doc(DO(), "bench", "d103"), mu("director@x.com", true), { merge: true }));
  await assertFails(setDoc(doc(dmNE(), "bench", "d103"), mu("dm2@x.com", true), { merge: true }));                 // not another store
  await assertFails(setDoc(doc(dmNE(), "bench", "d101"), mu("someone@else.com", true), { merge: true }));              // signed by themselves
  await assertFails(setDoc(doc(dmNE(), "bench", "d101"), mu("dm2@x.com", true, { code: "R" }), { merge: true }));  // nothing but the switch
  await assertFails(setDoc(doc(dmNE(), "bench", "d101"), mu("dm2@x.com", "yes"), { merge: true }));
  await assertFails(setDoc(doc(dmNE(), "bench", "mu2"), mu("dm2@x.com", true, { fmStore: "101", slot: "gm" })));
  await assertFails(setDoc(doc(as("viewer"), "bench", "d101"), mu("viewer@x.com", true), { merge: true }));
});

test("closer-store suggestions: the store's admins, District Manager and Director read them; GMs and the office don't", async () => {
  await env.withSecurityRulesDisabled(async c => { const db = c.firestore(); for (const n of ["101", "103"]) await setDoc(doc(db, "labor_home_store", n), { store: n, v: 2, out: [{ n: "Someone", z: "75201" }], in: [] }); });
  await assertSucceeds(getDoc(doc(dm(), "labor_home_store", "101")));
  await assertSucceeds(getDoc(doc(DO(), "labor_home_store", "103")));
  await assertSucceeds(getDoc(doc(admin(), "labor_home_store", "103")));
  await assertSucceeds(getDoc(doc(bk(), "labor_home_store", "101")));       // the Burger King admin: Burger Kings only
  await assertFails(getDoc(doc(bk(), "labor_home_store", "103")));
  await assertFails(getDoc(doc(cs(), "labor_home_store", "101")));          // the c-store admin: not Burger Kings
  await assertFails(getDoc(doc(as("coach", ["", "103"]), "labor_home_store", "101")));   // a DM at another store
  await assertFails(setDoc(doc(bk(), "labor_home_store", "101"), { store: "101", v: 2, out: [] }));   // only an all-stores admin writes
  await assertFails(getDoc(doc(dm(), "labor_home_store", "103")));          // not their store
  await assertFails(getDoc(doc(gm(), "labor_home_store", "101")));          // GMs don't see home ZIPs
  await assertFails(getDoc(doc(support(), "labor_home_store", "101")));
  await assertFails(getDoc(doc(as("viewer"), "labor_home_store", "101")));
  await assertFails(getDocs(collection(dm(), "labor_home_store")));          // no listing every store
  await assertSucceeds(getDocs(query(collection(dm(), "labor_home_store"), where("store", "in", ["101", "102"]))));
  await assertFails(setDoc(doc(dm(), "labor_home_store", "101"), { store: "101", v: 2, out: [] }));
  await assertSucceeds(setDoc(doc(admin(), "labor_home_store", "101"), { store: "101", v: 2, out: [] }));
  await assertFails(setDoc(doc(admin(), "labor_home_store", "101"), { store: "101", out: [] }));   // v 2 only
});

test("only admins import or change settings, so nobody can make themselves an editor", async () => {
  for (const db of [gm(), dm(), support()]) {
    for (const [col, id] of [["config", "app"], ["config", "auth"], ["config", "sales_index"], ["config", "labor_guide"], ["labor_days", "d101"], ["labor_people", "d101"], ["labor_payroll", "p"], ["labor_pay_store", "d101"], ["labor_hr", "roster"], ["labor_hr_store", "d101"], ["labor_cost_store", "d101"], ["labor_imports", "1"], ["sales_hourly", "101_2026-12"], ["sales_imports", "1"], ["login_codes", "x"]])
      await assertFails(setDoc(doc(db, col, id), { store: "101", v: 2, editors: { "manager@x.com": true } }, { merge: true }));
  }
  for (const [col, id] of [["config", "app"], ["config", "sync"], ["labor_days", "z"], ["labor_payroll", "z"], ["labor_pay_store", "z"], ["labor_hr", "z"], ["labor_hr_store", "z"], ["labor_cost_store", "z"], ["labor_people", "z"], ["labor_imports", "z"], ["sales_hourly", "z"], ["labor_variance", "z"], ["sales_imports", "z"]]) await assertSucceeds(setDoc(doc(admin(), col, id), { a: 1, v: 2 }));
  await assertFails(setDoc(doc(admin(), "login_codes", "z"), { a: 1 }));
  await assertFails(setDoc(doc(admin(), "something_else", "z"), { a: 1 }));
});

test("pay can't be written where a store can read it, even by an admin's old tab", async () => {
  const db = admin();
  await assertFails(setDoc(doc(db, "labor_people", "d101"), { rate: 12 }, { merge: true }));
  await assertFails(setDoc(doc(db, "labor_people", "new"), { store: "101", rate: 12 }));
  await assertSucceeds(setDoc(doc(db, "labor_people", "d101"), { status: "active" }, { merge: true }));
  for (const col of ["labor_pay_store", "labor_hr_store", "labor_cost_store"]) {
    await assertFails(setDoc(doc(db, col, "z"), { store: "101", rows: [{ rate: 12 }] }));
    await assertSucceeds(setDoc(doc(db, col, "z"), { v: 2, store: "101", rows: [] }));
    await assertSucceeds(deleteDoc(doc(db, col, "z")));
  }
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "labor_people", "old"), { store: "101", rate: 12 }));
  await assertSucceeds(updateDoc(doc(db, "labor_people", "old"), { rate: deleteField() }));
});

test("talent and notes: only about people below you, in your own stores", async () => {
  await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    for (const col of ["talent_manager", "talent_coach", "talent_director", "talent_admin"]) for (const s of ["101", "103", ""]) await setDoc(doc(db, col, "p" + s), { storeNum: s, notes: [], updatedAt: 5 });
  });
  const list = (db, col, stores) => getDocs(query(collection(db, col), where("storeNum", "in", stores)));
  const can = { talent_manager: [1, 1, 1], talent_coach: [0, 1, 1], talent_director: [0, 0, 1], talent_admin: [0, 0, 0] };
  for (const [col, ok] of Object.entries(can)) for (const [i, db] of [gm(), dm(), DO()].entries()) {
    const want = ok[i] ? assertSucceeds : assertFails;
    await want(list(db, col, ["101"]));
    await want(getDocs(query(collection(db, col), where("storeNum", "in", ["101"]), where("updatedAt", ">", 1))));
    await want(getDoc(doc(db, col, "p101")));
    await assertFails(list(db, col, ["", "101"]));          // records with no store: admins and the office only
    await assertFails(getDocs(collection(db, col)));
    if (i < 2) await assertFails(getDoc(doc(db, col, "p103")));
  }
  await assertFails(getDoc(doc(nobody(), "talent_manager", "p101")));
  // writing: the coach is a ticked editor, the manager isn't
  const w = { storeNum: "101", notes: arrayUnion({ at: 1 }) };
  await assertSucceeds(setDoc(doc(dm(), "talent_coach", "p101"), w, { merge: true }));
  await assertSucceeds(setDoc(doc(dm(), "talent_manager", "new"), w, { merge: true }));
  await assertFails(setDoc(doc(dm(), "talent_director", "p101"), w, { merge: true }));
  await assertFails(setDoc(doc(dm(), "talent_coach", "p103"), w, { merge: true }));   // can't pull someone in from another store
  await assertFails(setDoc(doc(dm(), "talent_coach", "p101"), { storeNum: "103" }, { merge: true }));
  await assertFails(deleteDoc(doc(dm(), "talent_coach", "p103")));
  await assertSucceeds(deleteDoc(doc(dm(), "talent_coach", "p101")));
  await assertFails(setDoc(doc(gm(), "talent_manager", "p101"), w, { merge: true }));
  await assertSucceeds(setDoc(doc(admin(), "talent_admin", "p"), w));
});

test("talent and notes can't go back on the roster record, only come off it", async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "employees", "old"), { storeNum: "101", notes: [{ at: 1 }], talent: { level: "promo" } }));
  for (const db of [dm(), admin()]) {
    await assertFails(setDoc(doc(db, "employees", "d101"), { notes: [{ at: 2 }] }, { merge: true }));
    await assertFails(setDoc(doc(db, "employees", "n2"), { storeNum: "101", talent: {} }));
    await assertFails(updateDoc(doc(db, "employees", "old"), { notes: arrayUnion({ at: 3 }) }));
    await assertSucceeds(updateDoc(doc(db, "employees", "old"), { name: "x" }));       // the rest still saves before the move
  }
  await assertSucceeds(updateDoc(doc(admin(), "employees", "old"), { notes: deleteField(), talent: deleteField() }));
});

test("Settings → Admins: unticking ends access at once; nobody can lock everyone out", async () => {
  const ref = db => doc(db, "config", "admins"), off = e => ({ on: { [e]: false } }), owner = as("admin", null, { lmEmail: "itsupport@dossaniparadise.com" });
  const roster = db => getDoc(doc(db, "labor_hr", "roster"));
  await assertSucceeds(roster(admin()));                                     // no list yet
  for (const db of [gm(), dm(), support()]) await assertFails(setDoc(ref(db), { on: { "coach@x.com": true } }, { merge: true }));
  await assertFails(setDoc(ref(admin()), off("admin@x.com"), { merge: true }));   // not yourself
  await assertSucceeds(setDoc(ref(owner), { on: { "someone@x.com": true } }, { merge: true }));
  await assertSucceeds(roster(admin()));                                     // not in the list: unchanged
  await assertSucceeds(setDoc(ref(owner), off("admin@x.com"), { merge: true }));
  await assertFails(roster(admin()));                                        // token still says admin
  await assertFails(getDocs(collection(admin(), "employees")));
  await assertFails(setDoc(ref(admin()), { on: { "admin@x.com": true } }, { merge: true }));   // can't tick themselves back on
  await assertSucceeds(getDoc(ref(admin())));                                // but their page can see it happened
  await assertSucceeds(getDocs(collection(support(), "employees")));
  await assertFails(deleteDoc(ref(owner)));
  await env.withSecurityRulesDisabled(c => setDoc(ref(c.firestore()), off("itsupport@dossaniparadise.com")));
  await assertSucceeds(roster(owner));
});

test("phones and emails: admins only, and gone for good once deleted", async () => {
  const c = { phone: "1", email: "a@x.com" };
  await env.withSecurityRulesDisabled(async x => {
    const db = x.firestore();   // once: asking twice fails in some library versions
    await setDoc(doc(db, "employee_contacts", "d101"), c);
    await setDoc(doc(db, "employees", "old"), Object.assign({ storeNum: "101", notes: [], persEmail: "" }, c));
  });
  for (const db of [nobody(), gm(), dm(), DO(), support(), as("viewer")]) {
    await assertFails(getDoc(doc(db, "employee_contacts", "d101")));
    await assertFails(getDocs(collection(db, "employee_contacts")));
    await assertFails(setDoc(doc(db, "employee_contacts", "d101"), c));
    await assertFails(deleteDoc(doc(db, "employee_contacts", "d101")));
  }
  for (const db of [dm(), admin()]) {   // can't go back on the roster record
    for (const k of ["phone", "email", "persEmail"]) await assertFails(setDoc(doc(db, "employees", "d101"), { [k]: "1" }, { merge: true }));
    await assertFails(setDoc(doc(db, "employees", "n3"), { storeNum: "101", phone: "1" }));
    await assertSucceeds(updateDoc(doc(db, "employees", "old"), { name: "x" }));   // records not moved yet still save
  }
  await assertSucceeds(updateDoc(doc(admin(), "employees", "old"), { talent: deleteField(), notes: deleteField() }));
  await assertSucceeds(updateDoc(doc(admin(), "employees", "old"), { phone: deleteField(), email: deleteField(), persEmail: deleteField() }));
  await assertSucceeds(getDocs(collection(admin(), "employee_contacts")));
  await assertSucceeds(setDoc(doc(admin(), "employee_contacts", "d102"), c));
  await assertFails(setDoc(doc(support(), "config", "privacy"), { contactsOff: false }));
  await assertSucceeds(setDoc(doc(admin(), "config", "privacy"), { contactsOff: true }));
  await assertFails(setDoc(doc(admin(), "employee_contacts", "d102"), c));
  await assertSucceeds(deleteDoc(doc(admin(), "employee_contacts", "d102")));
});

test("Paycom codes can come off a record but never go on", async () => {
  await env.withSecurityRulesDisabled(x => setDoc(doc(x.firestore(), "employees", "ee_A8G3"), { storeNum: "101", eeCode: "A8G3" }));
  for (const db of [dm(), admin()]) {
    await assertFails(setDoc(doc(db, "employees", "p_1"), { storeNum: "101", eeCode: "A8G3" }));
    await assertFails(setDoc(doc(db, "employees", "ee_B1C2"), { storeNum: "101" }));
    await assertFails(updateDoc(doc(db, "employees", "d101"), { eeCode: "A8G3" }));
    await assertFails(updateDoc(doc(db, "employees", "ee_A8G3"), { eeCode: "ZZZZ" }));
    await assertSucceeds(updateDoc(doc(db, "employees", "ee_A8G3"), { name: "x" }));   // still editable until scrubbed
  }
  const db = admin(), b = writeBatch(db); b.set(doc(db, "employees", "p_2"), { storeNum: "101", name: "x" }); b.delete(doc(db, "employees", "ee_A8G3"));
  await assertSucceeds(b.commit());
});

test("an admin for some stores: everything there, nothing anywhere else, no company-wide files", async () => {
  await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    for (const s of ["101", "102", "103", "1"]) await setDoc(doc(db, "labor_admin_store", s), { store: s, updatedAt: 5 });
    for (const s of ["101", "103", ""]) for (const col of ["talent_coach", "talent_admin"]) await setDoc(doc(db, col, "p" + s), { storeNum: s, notes: [], updatedAt: 5 });
  });
  const db = bk(), cols = Object.assign({ labor_admin_store: "store" }, SCOPED);
  for (const [col, f] of Object.entries(cols)) {
    const ok = await assertSucceeds(getDocs(query(collection(db, col), where(f, "in", ["101", "102"]))));
    if (ok.size !== 2) throw new Error(col + " returned " + ok.size);
    await assertSucceeds(getDocs(query(collection(db, col), where(f, "in", ["101", "102"]), where("updatedAt", ">", 1))));
    await assertFails(getDocs(collection(db, col)));
    await assertFails(getDocs(query(collection(db, col), where(f, "in", ["101", "103"]))));
    await assertFails(getDocs(query(collection(cs(), col), where(f, "in", ["101"]))));   // the c-store admin gets no Burger King
    await assertFails(getDocs(collection(cs(), col)));
  }
  await assertSucceeds(getDoc(doc(cs(), "labor_admin_store", "1")));
  for (const col of SALES) { await assertSucceeds(getDoc(doc(db, col, "101_2026-12"))); await assertFails(getDoc(doc(db, col, "103_2026-12"))); await assertFails(getDoc(doc(cs(), col, "101_2026-12"))); }
  for (const x of [db, cs()]) {   // files that cover every store, and app-wide settings
    for (const [col, id] of [["labor_payroll", "p"], ["labor_hr", "roster"], ["labor_hr", "old_rates"], ["sales_imports", "1"], ["config", "auth"], ["config", "findmi_snapshot"], ["employee_contacts", "z"]]) await assertFails(getDoc(doc(x, col, id)));
    for (const [col, id] of [["config", "app"], ["config", "auth"], ["config", "privacy"], ["config", "sales_index"], ["labor_days", "d101"], ["labor_payroll", "z"], ["labor_hr", "z"], ["labor_admin_store", "101"], ["labor_pay_store", "d101"], ["labor_imports", "z"], ["sales_hourly", "101_z"], ["sales_imports", "z"], ["employee_contacts", "z"]])
      await assertFails(setDoc(doc(x, col, id), { store: "101", v: 2 }, { merge: true }));
    await assertFails(deleteDoc(doc(x, "labor_people", "d101")));
    await assertFails(setDoc(doc(x, "config", "admins"), { on: { "coach@x.com": true }, scope: { "coach@x.com": "all" } }, { merge: true }));
    await assertFails(setDoc(doc(x, "config", "admins"), { on: {}, scope: { "bk@x.com": "all", "cs@x.com": "all" } }, { merge: true }));
  }
  // editing, without being a ticked editor
  await assertSucceeds(setDoc(doc(db, "employees", "n"), { storeNum: "101" }));
  await assertSucceeds(updateDoc(doc(db, "employees", "corp"), { name: "x" }));
  await assertSucceeds(setDoc(doc(db, "bench", "d101"), { fmStore: "102", code: "R" }, { merge: true }));
  await assertSucceeds(deleteDoc(doc(db, "employees", "d102")));
  await assertSucceeds(setDoc(doc(db, "labor_people", "d101"), { status: "leave" }, { merge: true }));
  for (const col of ["talent_coach", "talent_admin"]) { await assertSucceeds(getDocs(query(collection(db, col), where("storeNum", "in", ["", "101"])))); await assertSucceeds(updateDoc(doc(db, col, "p101"), { notes: [{ at: 1 }] })); await assertFails(getDoc(doc(db, col, "p103"))); await assertFails(getDoc(doc(cs(), col, "p101"))); }
  await assertFails(setDoc(doc(db, "labor_people", "d101"), { rate: 9 }, { merge: true }));
  await assertFails(setDoc(doc(db, "labor_people", "d103"), { status: "leave" }, { merge: true }));
  await assertFails(setDoc(doc(db, "labor_people", "d103"), { store: "101" }, { merge: true }));   // can't pull someone in
  await assertFails(updateDoc(doc(db, "employees", "d103"), { storeNum: "101" }));
  await assertFails(deleteDoc(doc(db, "bench", "d103")));
  await assertFails(setDoc(doc(cs(), "employees", "n2"), { storeNum: "101" }));
  await assertFails(setDoc(doc(cs(), "config", "labor_guide"), { a: 3 }));
});

test("pay by store is for that store's admins only", async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "labor_admin_store", "101"), { store: "101", updatedAt: 5 }));
  for (const db of [nobody(), gm(), dm(), DO(), support(), as("viewer")]) await assertFails(getDoc(doc(db, "labor_admin_store", "101")));
  await assertSucceeds(getDocs(collection(admin(), "labor_admin_store")));
  await assertSucceeds(setDoc(doc(admin(), "labor_admin_store", "101"), { store: "101", hr: [] }, { merge: true }));
});

test("a store's Director and District Manager read its pay; its GM, support, viewers and other stores' leaders don't", async () => {
  await env.withSecurityRulesDisabled(async c => { for (const s of ["101", "103", "PQS05", ""]) await setDoc(doc(c.firestore(), "labor_lead_store", s || "none"), { store: s, v: 2, updatedAt: 5 }); });
  const one = (db, s) => getDoc(doc(db, "labor_lead_store", s)), csdm = as("coach", ["", "PQS05"]), csgm = as("manager", ["PQS05"]);
  for (const db of [dm(), DO(), bk(), admin()]) await assertSucceeds(one(db, "101"));
  await assertSucceeds(getDocs(query(collection(dm(), "labor_lead_store"), where("store", "in", ["101"]))));
  await assertSucceeds(one(csdm, "PQS05"));
  for (const db of [nobody(), gm(), support(), as("viewer"), csdm, csgm, cs()]) await assertFails(one(db, "101"));
  await assertFails(one(csgm, "PQS05"));
  for (const db of [dm(), bk()]) { await assertFails(one(db, "103")); await assertFails(getDocs(collection(db, "labor_lead_store"))); }
  await assertFails(one(dm(), "none"));
  for (const db of [dm(), DO(), bk(), gm()]) await assertFails(setDoc(doc(db, "labor_lead_store", "101"), { store: "101", v: 2 }, { merge: true }));
  await assertSucceeds(setDoc(doc(admin(), "labor_lead_store", "101"), { store: "101", v: 2, hr: [] }, { merge: true }));
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "config", "pay"), { admins: false }));   // the Salaries switch covers them too
  for (const db of [dm(), DO(), bk()]) await assertFails(one(db, "101"));
  await assertSucceeds(one(admin(), "101"));
  await env.withSecurityRulesDisabled(c => deleteDoc(doc(c.firestore(), "config", "pay")));
});

test("changing an admin's stores ends the old access at once; a token from before admins had stores opens nothing", async () => {
  const one = db => getDoc(doc(db, "employees", "d101")), ref = db => doc(db, "config", "admins"), roster = db => getDoc(doc(db, "labor_hr", "roster"));
  await assertSucceeds(one(bk()));
  await assertSucceeds(setDoc(ref(admin()), { on: { "bk@x.com": true }, scope: { "bk@x.com": "bk" } }, { merge: true }));
  await assertSucceeds(one(bk()));
  await assertSucceeds(setDoc(ref(admin()), { on: { "bk@x.com": true }, scope: { "bk@x.com": "cstore" } }, { merge: true }));
  await assertFails(one(bk())); await assertFails(setDoc(doc(bk(), "employees", "n"), { storeNum: "101" }));
  await assertSucceeds(setDoc(ref(admin()), { on: { "bk@x.com": false }, scope: { "bk@x.com": "bk" } }, { merge: true }));
  await assertFails(one(bk()));   // unticked: the store list in the token doesn't count either
  await assertSucceeds(setDoc(ref(admin()), { on: { "admin@x.com": true }, scope: { "admin@x.com": "bk" } }, { merge: true }));
  await assertFails(roster(admin()));   // was all stores, now limited
  await env.clearFirestore();
  await assertFails(roster(as("admin"))); await assertFails(one(as("admin"))); await assertFails(setDoc(ref(as("admin")), { on: {} }));
  await assertSucceeds(roster(as("admin", null, { lmEmail: "itsupport@dossaniparadise.com" })));
});

test("Tuning: only admins. All-stores admins tune everything, scoped admins only their own stores; Directors never", async () => {
  const guide = db => doc(db, "config", "labor_guide"), tuners = db => doc(db, "config", "tuners");
  const one = (n, v) => ({ stores: { [n]: { spmh: v, by: "x" } } });
  await env.withSecurityRulesDisabled(async x => { const d = x.firestore(); await setDoc(guide(d), { spmh: 55, stores: { "101": { spmh: 50 }, "103": { spmh: 52 } } }); await setDoc(tuners(d), { on: { "paul@x.com": true } }); });
  const DOt = as("director", ["", "101", "102"], { lmEmail: "paul@x.com" }), otherDO = as("director", ["", "103"], { lmEmail: "other@x.com" });
  const bkAdmin = as("admin", ["", "101", "102"], { lmEmail: "bk@x.com", lmScope: "bk" });
  // a Director can't tune, even one still ticked in the old config/tuners, and nobody can change that list any more
  await assertFails(setDoc(guide(DOt), one("101", 60), { merge: true }));
  for (const db of [DOt, bkAdmin, support(), dm(), admin()]) await assertFails(setDoc(tuners(db), { on: { "paul@x.com": true } }, { merge: true }));
  // scoped admin: their own stores, nothing else, nothing at the top
  await assertSucceeds(setDoc(guide(bkAdmin), one("101", 60), { merge: true }));
  await assertSucceeds(setDoc(guide(bkAdmin), { stores: { "101": { spmh: 61, mix: 40 }, "102": { spmh: 61 } } }, { merge: true }));
  await assertFails(setDoc(guide(bkAdmin), one("103", 60), { merge: true }));
  await assertFails(setDoc(guide(bkAdmin), { spmh: 40 }, { merge: true }));
  await assertFails(setDoc(guide(bkAdmin), Object.assign({ spmh: 40 }, one("101", 60)), { merge: true }));
  await assertFails(updateDoc(guide(bkAdmin), { stores: { "101": { spmh: 1 } } }));   // replacing the whole map drops store 103
  await assertFails(deleteDoc(guide(bkAdmin)));
  // Directors, a DM, a GM and support can't tune at all
  for (const db of [DOt, otherDO, dm(), gm(), support()]) await assertFails(setDoc(guide(db), one("101", 70), { merge: true }));
  // all-stores admin: any store, the default at the top (blend included), and the latest save wins
  await assertSucceeds(setDoc(guide(admin()), Object.assign({ spmh: 54, mix: 30 }, one("103", 49)), { merge: true }));
  await assertSucceeds(setDoc(guide(admin()), one("101", 48), { merge: true }));
  const d = (await assertSucceeds(getDoc(guide(gm())))).data();
  if (d.stores["101"].spmh !== 48 || d.stores["102"].spmh !== 61 || d.stores["103"].spmh !== 49 || d.spmh !== 54 || d.mix !== 30) throw new Error(JSON.stringify(d));
});

test("Company crew average: everyone reads it, only an all-stores admin writes it", async () => {
  const ca = db => doc(db, "config", "crew_avg"), v = { co: { team: { sum: 10, n: 5 } }, newShare: 0.1, n: 5 };
  const bkAdmin = as("admin", ["", "101", "102"], { lmEmail: "bk@x.com", lmScope: "bk" });
  for (const db of [bkAdmin, DO(), dm(), gm(), support()]) await assertFails(setDoc(ca(db), v));
  await assertFails(setDoc(ca(nobody()), v));
  await assertSucceeds(setDoc(ca(admin()), v));
  await assertFails(setDoc(ca(admin()), { n: 5 }));
  for (const db of [gm(), DO(), bkAdmin]) await assertSucceeds(getDoc(ca(db)));
  await assertFails(getDoc(ca(nobody())));
});

test("Roster averages: only an all-stores admin writes them", async () => {
  const r = db => doc(db, "labor_roster_store", "101"), v = { v: 2, store: "101", w: 12.5, h: 26, M: 2000 };
  for (const db of [as("admin", ["", "101"], { lmEmail: "bk@x.com", lmScope: "bk" }), DO(), dm(), gm(), support()]) await assertFails(setDoc(r(db), v));
  await assertSucceeds(setDoc(r(admin()), v));
  await assertSucceeds(getDoc(r(gm()))); await assertFails(getDoc(doc(as("manager", ["102"]), "labor_roster_store", "101")));
});

test("the total fsync.js asks for after a bulk change: own stores only", async () => {
  const total = (db, col, ...w) => getAggregateFromServer(query(collection(db, col), ...w, where("updatedAt", ">", 1)), { n: count(), sum: sum("updatedAt") });
  for (const [col, f] of Object.entries(SCOPED).filter(([c]) => ["employees", "labor_people", "labor_days"].includes(c))) {
    const a = (await assertSucceeds(total(gm(), col, where(f, "in", ["101"])))).data(); assert.deepStrictEqual(a, { n: 1, sum: 5 });
    await assertFails(total(gm(), col, where(f, "in", ["101", "103"]))); await assertFails(total(gm(), col));
    await assertSucceeds(total(admin(), col));
  }
});

test("a Director or District Manager reads the people of their own C-stores, by code, and no others", async () => {
  await env.withSecurityRulesDisabled(async c => { for (const s of ["PQS05", "STS"]) await setDoc(doc(c.firestore(), "labor_hr_store", s), { v: 2, cs: true, store: s, rows: [] }); });
  for (const db of [as("director", ["PQS05", ""]), as("coach", ["PQS05", ""]), as("admin", ["PQS05"], { lmScope: "cstore" })]) {
    await assertSucceeds(getDocs(query(collection(db, "labor_hr_store"), where("store", "in", ["PQS05"]))));
    await assertFails(getDoc(doc(db, "labor_hr_store", "STS"))); await assertFails(getDoc(doc(db, "labor_hr", "roster")));
  }
  await assertFails(getDoc(doc(gm(), "labor_hr_store", "PQS05")));
  // C-store sales: the same people, by the code the record's name starts with; only an all-stores admin uploads
  await env.withSecurityRulesDisabled(async c => { for (const s of ["PQS05", "STS"]) await setDoc(doc(c.firestore(), "sales_daily", s + "_2026"), { store: s, year: "2026", cs: true, days: {} }); });
  for (const db of [as("director", ["PQS05", ""]), as("coach", ["PQS05", ""]), as("admin", ["PQS05"], { lmScope: "cstore" })]) {
    await assertSucceeds(getDoc(doc(db, "sales_daily", "PQS05_2026")));
    await assertFails(getDoc(doc(db, "sales_daily", "STS_2026")));
    await assertFails(setDoc(doc(db, "sales_daily", "PQS05_2026"), { days: {} }, { merge: true }));
  }
  for (const db of [gm(), dm(), bk()]) await assertFails(getDoc(doc(db, "sales_daily", "PQS05_2026")));
  await env.withSecurityRulesDisabled(async c => { for (const s of ["PQS05", "STS"]) await setDoc(doc(c.firestore(), "sales_daily", s + "_traffic"), { store: s, cs: true, traffic: {} }); });
  await assertSucceeds(getDoc(doc(as("coach", ["PQS05", ""]), "sales_daily", "PQS05_traffic")));
  await assertFails(getDoc(doc(as("coach", ["PQS05", ""]), "sales_daily", "STS_traffic")));
  await env.withSecurityRulesDisabled(async c => { for (const s of ["PQS05", "STS"]) await setDoc(doc(c.firestore(), "sales_daily", s + "_2026_punches"), { store: s, cs: true, punches: {} }); });
  await assertSucceeds(getDoc(doc(as("coach", ["PQS05", ""]), "sales_daily", "PQS05_2026_punches")));
  // a C-store's GM: sales and the clock times to fix, not the punches or what's worked out from them, and no other store
  await env.withSecurityRulesDisabled(async c => { for (const id of ["PQS05_fix", "PQS05_turnover", "STS_fix"]) await setDoc(doc(c.firestore(), "sales_daily", id), { cs: true }); });
  const cgm = as("manager", ["PQS05"]);
  for (const id of ["PQS05_2026", "PQS05_traffic", "PQS05_fix"]) await assertSucceeds(getDoc(doc(cgm, "sales_daily", id)));
  for (const id of ["PQS05_2026_punches", "PQS05_turnover", "STS_fix", "STS_2026"]) await assertFails(getDoc(doc(cgm, "sales_daily", id)));
  await assertSucceeds(getDoc(doc(as("coach", ["PQS05", ""]), "sales_daily", "PQS05_turnover")));
  for (const db of [as("coach", ["PQS05", ""]), gm(), dm(), bk()]) await assertFails(getDoc(doc(db, "sales_daily", "STS_2026_punches")));
  // time off by its Paycom code: only people who see every store
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), "sales_daily", "timeoff_PQS05_2026"), { store: "PQS05", cs: true, off: {} }); });
  for (const db of [as("coach", ["PQS05", ""]), as("admin", ["PQS05"], { lmScope: "cstore" }), gm(), dm(), bk()]) await assertFails(getDoc(doc(db, "sales_daily", "timeoff_PQS05_2026")));
  await assertSucceeds(getDoc(doc(admin(), "sales_daily", "timeoff_PQS05_2026")));
  await assertFails(setDoc(doc(as("admin", ["PQS05"], { lmScope: "cstore" }), "sales_daily", "PQS05_2026_punches"), { punches: {} }, { merge: true }));
  await assertSucceeds(setDoc(doc(admin(), "sales_daily", "PQS05_2026"), { days: {} }, { merge: true }));
});

test("salaries switched off: no pay for an admin for some stores, and only the owner can switch it", async () => {
  const own = as("admin", null, { lmScope: "all", lmEmail: "itsupport@dossaniparadise.com" }), sw = db => doc(db, "config", "pay");
  const pay = db => getDocs(query(collection(db, "labor_admin_store"), where("store", "in", ["101", "102"])));
  await env.withSecurityRulesDisabled(async c => { for (const s of ["101", "102", "1"]) await setDoc(doc(c.firestore(), "labor_admin_store", s), { store: s, updatedAt: 5 }); });
  await assertSucceeds(pay(bk()));   // never set: on
  for (const db of [bk(), cs(), admin(), DO(), gm(), support()]) { await assertSucceeds(getDoc(sw(db))); await assertFails(setDoc(sw(db), { admins: true })); }
  await assertFails(setDoc(sw(own), { admins: "no" }));
  await assertSucceeds(setDoc(sw(own), { admins: false }));
  await assertFails(pay(bk())); await assertFails(getDoc(doc(cs(), "labor_admin_store", "1")));
  for (const db of [own, admin()]) { await assertSucceeds(pay(db)); await assertSucceeds(getDocs(collection(db, "labor_payroll"))); }   // all stores: labor cost is worked out from pay
  await assertSucceeds(getDocs(query(collection(bk(), "labor_hr_store"), where("store", "in", ["101"]))));   // the rest of their data still loads
  for (const db of [DO(), gm(), support(), as("viewer")]) await assertFails(getDoc(doc(db, "labor_admin_store", "101")));
  await assertSucceeds(setDoc(sw(own), { admins: true })); await assertSucceeds(pay(bk()));
});

test("C-store coverage plans: the store's people read them and arrange people; admins and people ticked in config/cs_limits set the hours limit", async () => {
  const csgm = () => as("manager", ["PQS05"]), csdm = () => as("coach", ["", "PQS05", "PQS06"]), csdo = () => as("director", ["", "PQS05", "PQS06", "PQS07"]), other = () => as("manager", ["PQS09"]);
  const csa = () => as("admin", ["PQS05", "PQS06"], { lmScope: "cstore", lmEmail: "cs@x.com" });
  const plan = (o) => Object.assign({ code: "PQS05", pos: [{ n: "Cashier 1", s: false }], days: { "1": ["111111111111111111111111"] }, cap: { h: 280, at: 1, by: "dm@x.com" } }, o);
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "cs_plans", "PQS05"), plan()));
  for (const db of [csgm(), csdm(), csdo(), csa(), admin(), support()]) await assertSucceeds(getDoc(doc(db, "cs_plans", "PQS05")));
  for (const db of [other(), bk(), nobody()]) await assertFails(getDoc(doc(db, "cs_plans", "PQS05")));
  // the GM moves people but keeps the limit
  await assertSucceeds(setDoc(doc(csgm(), "cs_plans", "PQS05"), plan({ days: { "1": ["222222222222222222222222"] } })));
  await assertFails(setDoc(doc(csgm(), "cs_plans", "PQS05"), plan({ cap: { h: 400, at: 2, by: "gm@x.com" } })));
  await assertFails(setDoc(doc(csgm(), "cs_plans", "PQS05"), plan({ cap: null })));
  await assertFails(setDoc(doc(other(), "cs_plans", "PQS05"), plan()));
  // the Director and DM arrange people too, but can't change the limit unless an admin ticks them
  for (const db of [csdm(), csdo()]) { await assertSucceeds(setDoc(doc(db, "cs_plans", "PQS05"), plan({ days: { "1": ["333333333333333333333333"] } })));
    await assertFails(setDoc(doc(db, "cs_plans", "PQS05"), plan({ cap: { h: 300, at: 3, by: "x" } }))); }
  const sam = () => as("support", null, { lmEmail: "vp@x.com" });
  await assertFails(setDoc(doc(sam(), "cs_plans", "PQS05"), plan({ cap: { h: 300, at: 3, by: "x" } })));
  await assertFails(setDoc(doc(csdo(), "config", "cs_limits"), { setters: { "director@x.com": true } }));   // only an all-stores admin ticks people
  await assertSucceeds(setDoc(doc(admin(), "config", "cs_limits"), { setters: { "vp@x.com": true, "director@x.com": true } }));
  for (const db of [sam(), csdo(), csa(), admin()]) await assertSucceeds(setDoc(doc(db, "cs_plans", "PQS05"), plan({ cap: { h: 300, at: 3, by: "x" } })));
  await assertFails(setDoc(doc(csdm(), "cs_plans", "PQS05"), plan({ cap: { h: 310, at: 4, by: "x" } })));   // not ticked
  await assertFails(setDoc(doc(csdo(), "cs_plans", "PQS09"), plan({ code: "PQS09" })));   // ticked, but not their store
  await assertSucceeds(setDoc(doc(admin(), "config", "cs_limits"), { setters: { "vp@x.com": false } }, { merge: true }));
  await assertFails(setDoc(doc(sam(), "cs_plans", "PQS05"), plan({ cap: { h: 320, at: 5, by: "x" } })));   // unticked: at once
  await assertFails(setDoc(doc(bk(), "cs_plans", "PQS05"), plan()));
  await assertFails(setDoc(doc(csdm(), "cs_plans", "PQS06"), plan()));   // the record must name its own store
  await assertFails(setDoc(doc(admin(), "cs_plans", "PQS05"), plan({ rate: 12 })));   // no pay in a plan
  await assertFails(deleteDoc(doc(csgm(), "cs_plans", "PQS05"))); await assertSucceeds(deleteDoc(doc(csa(), "cs_plans", "PQS05")));
  // pay: admins of the store with pay access only
  await assertSucceeds(setDoc(doc(csa(), "cs_plan_pay", "PQS05"), { code: "PQS05", rate: 12 }));
  for (const db of [csa(), admin()]) await assertSucceeds(getDoc(doc(db, "cs_plan_pay", "PQS05")));
  for (const db of [csgm(), csdm(), csdo(), support(), bk()]) await assertFails(getDoc(doc(db, "cs_plan_pay", "PQS05")));
  await assertFails(setDoc(doc(csdm(), "cs_plan_pay", "PQS05"), { code: "PQS05", rate: 99 }));
});
