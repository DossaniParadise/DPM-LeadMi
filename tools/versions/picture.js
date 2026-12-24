/* Pictures a new version of LeadMi with the made-up company in company.js, for the slideshow in versions.js. .github/workflows/versions.yml runs it after each merge.
   node tools/versions/picture.js <LeadMi before> <LeadMi after> <pull request .json> <out .json>
   Bench Plan's top screen changed: that picture, with boxes round what changed. Another screen did: a speech bubble, plus a picture of the screen
   that changed most, from its first change down. None did: the speech bubble alone. The words are the pull request's own "Problem:" and "Fix:" lines. */
const { chromium } = require("playwright"), http = require("http"), fs = require("fs"), path = require("path"), W = 1280, H = 800, DPR = 1.5;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png" };
// "Problem: …" up to a blank line, heading or list. "" when the pull request doesn't have the line.
const line = (body, k) => { const m = String(body || "").replace(/\r/g, "").match(new RegExp("^[ \\t>*_-]*" + k + "[ \\t]*:[*_]*[ \\t]*(.+(?:\\n(?![ \\t]*(?:\\n|#|-|\\*|_|<|Problem|Fix)).+)*)", "im")); return m ? m[1].replace(/\s+/g, " ").replace(/[*`]/g, "").trim().slice(0, 600) : ""; };
const DO = "Robin Demo", PLACES = [["", {}], ["a District Manager", { do: DO, dm: "Taylor Example" }], ["an opened store", { do: DO, dm: "Taylor Example", store: "9001" }], ["an opened C-store", { do: DO, dm: "Jordan Placeholder", store: "PQS91" }]];

async function shoot(br, dir, co) {   // -> { "Bench Plan": { png, name }, … }, each the whole page
  const srv = http.createServer((q, r) => { const f = path.join(dir, path.normalize(decodeURIComponent(q.url.split("?")[0]))); fs.readFile(f, (e, b) => { r.writeHead(e ? 404 : 200, { "content-type": TYPES[path.extname(f)] || "text/plain" }); r.end(e ? "" : b); }); });
  await new Promise(ok => srv.listen(0, ok));
  const base = "http://localhost:" + srv.address().port, fb = fs.readFileSync(path.join(__dirname, "firebase.js"), "utf8"), out = {};
  const cx = await br.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: DPR, timezoneId: "America/Chicago", reducedMotion: "reduce" }), p = await cx.newPage(), cors = { "access-control-allow-origin": "*" };
  p.on("pageerror", e => console.log("page error:", e.message));
  await p.clock.install({ time: co.NOW });
  await cx.route(u => !u.href.startsWith(base), r => { const u = r.request().url();
    if (/firebasejs/.test(u)) return r.fulfill({ contentType: "text/javascript", headers: cors, body: fb });
    if (/dpm-alignment/.test(u)) return r.fulfill({ contentType: "application/json", headers: cors, body: JSON.stringify(co.findmi) });
    return /fonts\.g/.test(u) ? r.continue() : r.abort(); });
  await cx.addInitScript(d => { window.__DB = JSON.parse(d); }, JSON.stringify(co.db));
  // the page's clock only moves here, until two pictures in a row match
  const settle = async full => { let was = null; for (let i = 0; i < 12; i++) { await p.clock.runFor(1500); await p.waitForTimeout(60); const b = await p.screenshot({ fullPage: full }); if (was && b.equals(was)) return b; was = b; } return was; };
  await p.goto(base + "/index.html"); await p.waitForFunction(() => document.querySelector("#gate.hidden"), null, { timeout: 20000, polling: 200 }).catch(async () => { await settle(false); });
  if (!(await p.locator("#gate.hidden").count())) throw new Error("LeadMi didn't sign in with the made-up company");
  await p.addStyleTag({ content: "#weeklyBanner, #verBadge, #verHead, #newVer { display: none !important; }" }); await p.evaluate(() => document.fonts.ready);
  await settle(false);
  const tabs = await p.evaluate(() => [...document.querySelectorAll("[data-tab]")].filter(b => b.offsetParent).map(b => [b.dataset.tab, b.textContent.replace(/^[^\w]+/, "").trim()]));
  for (const [tab, name] of tabs) for (const [where, at] of PLACES) { await p.evaluate(([t, a]) => { setTab(t); LMOrg.go(a); scrollTo(0, 0); }, [tab, at]); await p.mouse.move(1, H - 1); out[tab + where] = { png: await settle(true), name: name + (where ? ", " + where : "") }; }
  await p.evaluate(() => { LMOrg.go({}); openSettings(); }); out.settings = { png: await settle(false), name: "Settings" };
  await cx.close(); srv.close(); return out;
}
// Runs in a blank page: what differs between two pictures, as boxes in picture pixels, and the part to show
async function compare([a, b, w, h]) {
  const load = async s => { const i = new Image(); i.src = "data:image/png;base64," + s; await i.decode(); return i; };
  const [A, B] = [a && await load(a), await load(b)], G = 30, X = B.width, Y = B.height, px = i => { const c = new OffscreenCanvas(X, Y).getContext("2d"); if (i) c.drawImage(i, 0, 0); return c.getImageData(0, 0, X, Y).data; }, P = px(A), Q = px(B);
  const cols = Math.ceil(X / G), rows = Math.ceil(Y / G), hit = new Uint8Array(cols * rows); let n = 0;
  for (let i = 0; i < Q.length; i += 4) if (Math.abs(P[i] - Q[i]) + Math.abs(P[i + 1] - Q[i + 1]) + Math.abs(P[i + 2] - Q[i + 2]) > 60) { n++; const k = i / 4; hit[(k / X / G | 0) * cols + (k % X / G | 0)] = 1; }
  const boxes = [], seen = new Uint8Array(hit.length);
  hit.forEach((v, s) => { if (!v || seen[s]) return; const q = [s]; seen[s] = 1; let x0 = 1e9, y0 = 1e9, x1 = 0, y1 = 0; while (q.length) { const c = q.pop(), x = c % cols, y = c / cols | 0; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const m = x + dx, o = y + dy, k = o * cols + m; if (m >= 0 && o >= 0 && m < cols && o < rows && hit[k] && !seen[k]) { seen[k] = 1; q.push(k); } } } boxes.push([x0 * G, y0 * G, (x1 - x0 + 1) * G, (y1 - y0 + 1) * G]); });
  boxes.sort((p, q) => q[2] * q[3] - p[2] * p[3]);
  const top = boxes.length ? Math.max(0, Math.min(Y - h, Math.min(...boxes.map(b => b[1])) - 90)) : 0, c = new OffscreenCanvas(w, h), g = c.getContext("2d"); g.fillStyle = "#eaecf2"; g.fillRect(0, 0, w, h); g.drawImage(B, 0, -top);
  const inside = boxes.map(([x, y, bw, bh]) => { const t = Math.max(0, y - top), e = Math.min(h, y - top + bh); return [x, t, Math.min(bw, w - x), e - t]; }).filter(b => b[3] > 0).slice(0, 3);
  const blob = await c.convertToBlob({ type: "image/webp", quality: .82 }), img = await new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });
  return { n, img, box: inside.map(([x, y, bw, bh]) => [x / w, y / h, bw / w, bh / h].map(v => Math.round(v * 1000) / 10)).filter(b => b[2] * b[3] < 6000) };   // a box round nearly everything says nothing
}
async function picture(before, after, pr) {
  const v = +(fs.readFileSync(path.join(after, "index.html"), "utf8").match(/LEADMI_VERSION = "(\d+)"/) || [])[1];
  const doc = global.document; global.document = { readyState: "loading", addEventListener() {} };   // sales.js expects a page
  const co = require("./company.js")(require(path.resolve(after, "sales.js"))); global.document = doc;
  const br = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  try {
    const [A, B] = await Promise.all([shoot(br, before, co), shoot(br, after, co)]), p = await br.newPage(), cmp = (a, b) => p.evaluate(compare, [a && a.toString("base64"), b.toString("base64"), W * DPR, H * DPR]);
    const crop = async b => { const q = await br.newPage(); await q.setViewportSize({ width: W * DPR, height: H * DPR }); await q.setContent(`<body style="margin:0"><img style="display:block" src="data:image/png;base64,${b.toString("base64")}">`); const o = await q.screenshot(); await q.close(); return o; };
    const home = "staffing", main = await cmp(await crop(A[home].png), await crop(B[home].png)), MIN = 150;
    const x = { v, date: String(pr.merged_at || "").slice(0, 10), title: String(pr.title || "").slice(0, 200), problem: line(pr.body, "Problem"), fix: line(pr.body, "Fix") || String(pr.title || ""), bubble: "", pic: String(v), also: "", box: main.box }, pics = { [v]: main.img };
    if (main.n < MIN) {
      let best = null; for (const k of Object.keys(B)) { const d = await cmp(A[k] ? A[k].png : null, B[k].png); if (d.n >= MIN && (!best || d.n > best.n)) best = Object.assign(d, { name: B[k].name }); }
      x.box = []; x.bubble = best ? `${x.title} (${best.name})` : x.title;
      if (best) { x.also = v + "s"; x.box = best.box; pics[x.also] = best.img; }
    }
    return { entry: x, pics };
  } finally { await br.close(); }
}
module.exports = { picture, line };
if (require.main === module) { const [before, after, pr, out] = process.argv.slice(2);
  picture(before, after, JSON.parse(fs.readFileSync(pr, "utf8"))).then(r => { fs.writeFileSync(out, JSON.stringify(r)); console.log(`v${r.entry.v}:`, r.entry.bubble || "Bench Plan changed"); }).catch(e => { console.error(e); process.exit(1); }); }
