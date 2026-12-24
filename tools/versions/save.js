/* Run by .github/workflows/versions.yml after a merge to main: pictures every version since that workflow was added that isn't saved yet, and saves it.
   Usually that's the one just merged. When a run was missed, the next one catches up, oldest first, at most MOST at a time. */
const { execFileSync } = require("child_process"), fs = require("fs"), os = require("os"), path = require("path"), { picture } = require("./picture.js");
const API = "https://dpm-leadmi.vercel.app/api/versions", MOST = 10, E = process.env;
const git = (...a) => execFileSync("git", a, { maxBuffer: 1 << 28 }), verAt = c => +(String(git("show", c + ":index.html")).match(/LEADMI_VERSION = "(\d+)"/) || [])[1];
const get = async (url, headers) => { const r = await fetch(url, { headers }); if (!r.ok) throw new Error(`${new URL(url).pathname}: ${r.status}`); return r.json(); };
async function api(body) {   // a new token each time: they last minutes
  const t = (await get(E.ACTIONS_ID_TOKEN_REQUEST_URL + "&audience=leadmi-versions", { Authorization: "bearer " + E.ACTIONS_ID_TOKEN_REQUEST_TOKEN })).value;
  const r = await fetch(API, { method: "POST", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify(body) }), j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`save: ${r.status} ${j.error || ""}`); return j;
}
// main, oldest first, from the merge that added the workflow on -> [{ v, before, after }], one for each merge that changed the version number
function merged() {
  const added = String(git("log", "--first-parent", "-m", "--diff-filter=A", "--format=%H", "--", ".github/workflows/versions.yml")).trim().split("\n").pop();
  const L = String(git("rev-list", "--first-parent", "--reverse", added + "^..HEAD")).trim().split("\n"), out = [];
  L.forEach((after, i) => { const before = i ? L[i - 1] : String(git("rev-parse", after + "^")).trim(), v = verAt(after); if (v && v !== verAt(before)) out.push({ v, before, after }); });
  return out;
}
const unpack = c => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "leadmi-")); execFileSync("tar", ["-x", "-C", d], { input: git("archive", c) }); return d; };
async function main() {
  const have = new Set((await api({ have: true })).have), todo = merged().filter(x => !have.has(x.v)); let failed = 0;
  console.log(todo.length ? "To picture: " + todo.map(x => "v" + x.v).join(", ") : "Every version is saved.");
  for (const x of todo.slice(0, MOST)) try {
    const pr = await get(`${E.GITHUB_API_URL}/repos/${E.GITHUB_REPOSITORY}/pulls/${x.v}`, { Authorization: "Bearer " + E.GH_TOKEN, Accept: "application/vnd.github+json" });
    const r = await picture(unpack(x.before), unpack(x.after), pr); await api(r); console.log(`v${x.v}:`, r.entry.bubble || "Bench Plan changed");
  } catch (e) { failed++; console.error(`v${x.v} not saved, the next run tries again:`, e.message); }
  if (failed) process.exitCode = 1;
}
module.exports = { merged };
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
