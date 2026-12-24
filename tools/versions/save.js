/* Run by .github/workflows/versions.yml after a merge to main: pictures every version that isn't saved yet, and saves it.
   Usually that's the one just merged. The first run does them all, back to version 1, and a version a run missed is caught up by the next. */
const { execFileSync } = require("child_process"), fs = require("fs"), os = require("os"), path = require("path"), { browser, shoot, picture } = require("./picture.js");
const API = "https://dpm-leadmi.vercel.app/api/versions", E = process.env;
const git = (...a) => execFileSync("git", a, { maxBuffer: 1 << 28 });
const get = async (url, headers) => { const r = await fetch(url, { headers }); if (!r.ok) throw new Error(`${new URL(url).pathname}: ${r.status}`); return r.json(); };
async function api(body) {   // a new token each time: they last minutes
  const t = (await get(E.ACTIONS_ID_TOKEN_REQUEST_URL + "&audience=leadmi-versions", { Authorization: "bearer " + E.ACTIONS_ID_TOKEN_REQUEST_TOKEN })).value;
  const r = await fetch(API, { method: "POST", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify(body) }), j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`save: ${r.status} ${j.error || ""}`); return j;
}
// main, oldest first -> [{ v, before, after }], one for each merged pull request, whose number is the version
function merged() {
  return String(git("log", "--first-parent", "--reverse", "--format=%H %P\t%s")).trim().split("\n").map(l => { const [ids, s] = l.split("\t"), [after, before] = ids.split(" "); return { v: +(s.match(/^Merge pull request #(\d+)|\(#(\d+)\)$/) || []).slice(1).find(Boolean), before, after }; }).filter(x => x.v && x.before);
}
const unpack = c => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "leadmi-")); execFileSync("tar", ["-x", "-C", d], { input: git("archive", c) }); return d; };
async function main() {
  const have = new Set((await api({ have: true })).have), todo = merged().filter(x => !have.has(x.v)), n = Math.min(os.cpus().length, todo.length); let failed = 0;
  console.log(todo.length ? "To picture: " + todo.map(x => "v" + x.v).join(", ") : "Every version is saved.");
  await Promise.all(Array.from({ length: n }, async (_, i) => {   // a browser for each processor, each with its own stretch of versions
    const br = await browser(); let last = {};   // the pictures of one version are the "before" of the next
    const shots = async c => { if (last.c === c) return last.s; const d = unpack(c); try { return await shoot(br, d); } finally { fs.rmSync(d, { recursive: true }); } };
    for (const x of todo.slice(Math.ceil(i * todo.length / n), Math.ceil((i + 1) * todo.length / n))) try {
      const pr = await get(`${E.GITHUB_API_URL}/repos/${E.GITHUB_REPOSITORY}/pulls/${x.v}`, { Authorization: "Bearer " + E.GH_TOKEN, Accept: "application/vnd.github+json" });
      const A = await shots(x.before), B = await shots(x.after); last = { c: x.after, s: B };
      const r = await picture(br, A, B, pr); await api(r); console.log(`v${x.v}:`, r.entry.bubble || "Bench Plan changed");
    } catch (e) { failed++; console.error(`v${x.v} not saved, the next run tries again:`, e.message); }
    await br.close();
  }));
  if (failed) process.exitCode = 1;
}
module.exports = { merged };
if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
