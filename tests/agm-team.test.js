/* AGMs count as team members, and a store without one isn't short for it. Run: node --test tests/agm-team.test.js */
const test = require("node:test"), assert = require("node:assert");
globalThis.window = globalThis; globalThis.addEventListener = () => {}; globalThis.dispatchEvent = () => {}; globalThis.SESSION = { role: "admin", scope: "all" };
require("../staffing.js");
const S = globalThis.LeadMiStaffing;
// one store with a goal of 3 team members and 1 shift manager. managers: FindMi's list
function store(managers) {
  S._bench.docs = { target_101: { team: 3, shift: 1 } };
  const people = { g: { name: "Gee Em", role: "Mgmt Salary", store: "101" }, a1: { name: "Ay One", role: "Mgmt Salary", store: "101" }, a2: { name: "Ay Two", role: "Mgmt Hrly", store: "101" }, s: { name: "Es Em", role: "Mgmt Hrly", store: "101" }, t1: { name: "Tee One", role: "Crew", store: "101" }, t2: { name: "Tee Two", role: "Crew", store: "101" } };
  ["a1", "a2"].forEach(k => { if (!managers.some(m => m.name === people[k].name)) delete people[k]; });
  return S.benchModel({ stores: { 101: { name: "Sample" } }, people, findmi: { restaurants: [{ storeNumber: "101", storeName: "Sample", managers }] } }).stores[0];
}
const GM = { name: "Gee Em", title: "GM" }, A1 = { name: "Ay One", title: "AGM" }, A2 = { name: "Ay Two", title: "AGM" };
const nums = s => [s.have.team, s.varTeam, s.have.shift, s.varShift];
test("each AGM, salaried or hourly, counts once as a team member and never as a shift manager", () => {
  assert.deepEqual(nums(store([GM])), [2, -1, 1, 0]); assert.deepEqual(nums(store([GM, A1])), [3, 0, 1, 0]); assert.deepEqual(nums(store([GM, A1, A2])), [4, 1, 1, 0]);
});
test("the GM isn't counted", () => { assert.equal(store([GM]).have.team, store([]).have.team); });
