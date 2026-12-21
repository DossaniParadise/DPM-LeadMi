/* Checks firestore.rules against the Firestore emulator with made-up data. Never touches the live database.
   Needs Java and, once, somewhere outside this repo: npm i firebase-tools @firebase/rules-unit-testing firebase
   Then: NODE_PATH=<that folder>/node_modules npx firebase emulators:exec --only firestore --project demo-leadmi \
           "node --test tests/firestore.rules.test.js" */
const test = require("node:test");
const fs = require("fs"), path = require("path");
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, collection, query, where, writeBatch } = require("firebase/firestore");

let env;
const soon = () => Math.floor(Date.now() / 1000) + 3600;
const as = (role, stores, over) => env.authenticatedContext("u_" + role, Object.assign({ lmRole: role, lmEmail: role + "@x.com", lmExp: soon() }, stores ? { lmStores: stores } : {}, over)).firestore();
const gm = o => as("manager", ["101"], o), dm = o => as("coach", ["", "101", "102"], o), DO = () => as("director", ["", "101", "102", "103"]);
const admin = () => as("admin"), support = () => as("support"), nobody = () => env.unauthenticatedContext().firestore();
const EDITORS = { "coach@x.com": true, "support@x.com": true };
const SCOPED = { employees: "storeNum", bench: "fmStore", labor_days: "store", labor_people: "store", labor_pay_store: "store", labor_hr_store: "store" };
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
  const old = as("admin", null, { lmExp: 1 });
  await assertFails(getDocs(collection(old, "employees")));
});

test("each person reads their own stores and no others", async () => {
  for (const [db, mine, not] of [[gm(), ["101"], ["102", "103"]], [dm(), ["101", "102"], ["103"]], [DO(), ["101", "102", "103"], []]]) {
    for (const [col, f] of Object.entries(SCOPED)) {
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
    for (const col of [...Object.keys(SCOPED), ...SALES, "labor_payroll", "labor_imports"]) await assertSucceeds(getDocs(collection(db, col)));
    await assertSucceeds(getDocs(query(collection(db, "employees"), where("updatedAt", ">", 1))));
    await assertFails(getDoc(doc(db, "login_codes", "x")));
  }
  await assertSucceeds(getDoc(doc(admin(), "labor_hr", "roster")));
  await assertFails(getDoc(doc(support(), "labor_hr", "roster")));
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

test("only admins import or change settings, so nobody can make themselves an editor", async () => {
  for (const db of [gm(), dm(), support()]) {
    for (const [col, id] of [["config", "app"], ["config", "auth"], ["config", "sales_index"], ["config", "labor_guide"], ["labor_days", "d101"], ["labor_people", "d101"], ["labor_payroll", "p"], ["labor_pay_store", "d101"], ["labor_hr", "roster"], ["labor_hr_store", "d101"], ["labor_imports", "1"], ["sales_hourly", "101_2026-12"], ["sales_imports", "1"], ["login_codes", "x"]])
      await assertFails(setDoc(doc(db, col, id), { store: "101", editors: { "manager@x.com": true } }, { merge: true }));
  }
  for (const [col, id] of [["config", "app"], ["config", "sync"], ["labor_days", "z"], ["labor_payroll", "z"], ["labor_pay_store", "z"], ["labor_hr", "z"], ["labor_hr_store", "z"], ["labor_imports", "z"], ["sales_hourly", "z"], ["labor_variance", "z"], ["sales_imports", "z"]]) await assertSucceeds(setDoc(doc(admin(), col, id), { a: 1 }));
  await assertFails(setDoc(doc(admin(), "login_codes", "z"), { a: 1 }));
  await assertFails(setDoc(doc(admin(), "something_else", "z"), { a: 1 }));
});
