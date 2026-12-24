/* LeadMi: how the app changed, one version at a time. Only IT Support (OWNER_EMAIL) gets it, by clicking the version number.
   index.html loads this file on that click, so nobody else downloads it.
   Nothing about a version is in this file or this repository, which is public. It sits in Firestore, where firestore.rules lets only the owner read it:
     versions/index      { list: { "58": { v, date, title, problem, fix, bubble, pic, also, box }, … } }   problem "" = the pull request didn't say why
     versions/{picture}  { img }   one picture as a data URL, of a made-up company
   bubble: nothing on screen changed, so a speech bubble says what did, over the picture before it. pic: the picture that shows, by its id below.
   also: the change was on another screen. Playing stays on pic with the bubble; paused, this picture of that screen shows instead.
   box: where the paused picture differs from the version just before it, [{ left, top, width, height }] in % of the picture.
   Each merge to main adds its own version: .github/workflows/versions.yml pictures it (tools/versions/picture.js) and api/versions.js saves it.
   "Add versions" takes a file { list: [...], pics: { picture: data URL } } and saves it, for versions from before that. */
(function (root) {
  "use strict";
  const FLIP = 600, READ = 2200;   // ms on a picture while playing, and on a speech bubble
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ref = id => FS.doc(FS.db, "versions", String(id));
  let el = null, list = [], at = 0, timer = null, shots = {}, asked = 0;

  const css = `
  #verShow { position: fixed; inset: 0; z-index: 100001; background: var(--bg); display: none; flex-direction: column; } #verShow.on { display: flex; }
  #verShow .vh { background: var(--navy); border-bottom: 3px solid var(--red); color: #fff; padding: 10px 16px; display: flex; align-items: center; gap: 12px; }
  #verShow .vh h2 { font-family: var(--font-display); font-size: 1rem; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; margin-right: auto; } #verShow .vh .x { color: #fff; }
  #verShow .vb { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 16px; padding: 16px; }
  #verShow .stage { min-height: 0; container-type: size; display: grid; place-items: center; }
  #verShow .page { position: relative; width: min(100cqw, 160cqh); aspect-ratio: 16 / 10; background: var(--surface); border-radius: 4px; box-shadow: var(--shadow-md), 3px 3px 0 #fff, 4px 4px 0 var(--line-2), 7px 7px 0 #fff, 8px 8px 0 var(--line-2); }
  #verShow .page img { position: absolute; inset: 0; width: 100%; height: 100%; border-radius: 4px; }
  #verShow .page .new { animation: verMorph .32s ease-in-out; } #verShow .page .still { animation: none; } @keyframes verMorph { from { opacity: 0; } }
  #verShow .corner { position: absolute; right: 0; bottom: 0; width: 84px; height: 84px; background: linear-gradient(135deg, var(--tint-2) 0 50%, var(--bg) 50%); clip-path: polygon(100% 0, 100% 100%, 0 100%, 0 0); filter: drop-shadow(-2px -2px 3px rgba(20,16,74,.25)); border-top-left-radius: 8px; transform-origin: 100% 100%; }
  #verShow .corner b { position: absolute; left: 9px; top: 12px; font-size: 1rem; color: var(--navy); font-variant-numeric: tabular-nums; } #verShow .corner.turn { animation: verTurn .32s ease-out; } @keyframes verTurn { from { transform: scale(.25); } }
  #verShow .spot { position: absolute; border: 3px solid var(--red); border-radius: 8px; box-shadow: 0 0 0 3px rgba(255,255,255,.75); pointer-events: none; } #verShow.play .spot { display: none; }
  #verShow .say { position: absolute; right: 92px; bottom: 34px; max-width: min(420px, 60%); background: var(--surface); border: 2px solid var(--navy); border-radius: 16px; padding: 12px 16px; font-size: 1rem; font-weight: 700; line-height: 1.35; box-shadow: var(--shadow-md); }
  #verShow .say::after { content: ""; position: absolute; right: -10px; bottom: 14px; width: 16px; height: 16px; background: var(--surface); border: solid var(--navy); border-width: 2px 2px 0 0; transform: rotate(45deg); }
  #verShow .story { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow-sm); padding: 16px; overflow: auto; }
  #verShow .story h3 { font-size: 1.15rem; font-weight: 800; line-height: 1.25; } #verShow .story .when { color: var(--muted); font-size: .8rem; margin-bottom: 14px; }
  #verShow .story h4 { font-size: .85rem; font-weight: 800; margin: 14px 0 3px; color: var(--bad); } #verShow .story h4.f { color: var(--ok); } #verShow .story p { font-size: .95rem; line-height: 1.5; }
  #verShow .story textarea { width: 100%; min-height: 74px; margin: 6px 0; } #verShow .story .hint { color: var(--muted); font-size: .85rem; } #verShow.play .story .more { visibility: hidden; }
  #verShow .vf { background: var(--surface); border-top: 1px solid var(--line); padding: 10px 16px; display: flex; align-items: center; gap: 8px; } #verShow .vf input[type=range] { flex: 1; min-width: 60px; accent-color: var(--navy); padding: 0; }
  #verShow .vf .n { font-size: .8rem; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; } #verShow .vf .go { min-width: 84px; }
  @media (max-width: 760px) { #verShow .vb { grid-template-columns: 1fr; grid-template-rows: auto minmax(0, 1fr); padding: 10px 14px 10px 10px; } #verShow .stage { container-type: inline-size; } #verShow .page { width: 100%; } #verShow .corner { width: 56px; height: 56px; } #verShow .corner b { left: 5px; top: 7px; font-size: .75rem; } #verShow .say { right: 62px; bottom: 14px; max-width: 72%; font-size: .78rem; padding: 8px 10px; } }
  @media (max-width: 480px) { #verShow .vf { flex-wrap: wrap; } #verShow .vf input[type=range] { order: -1; flex: 1 0 100%; } #verShow .vf .n { margin-left: auto; } }
  @media (prefers-reduced-motion: reduce) { #verShow .page .new, #verShow .corner.turn { animation: none; } }`;

  function build() {
    const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);
    el = document.createElement("div"); el.id = "verShow"; el.setAttribute("role", "dialog"); el.setAttribute("aria-label", "How LeadMi changed");
    el.innerHTML = `<div class="vh"><h2>How LeadMi changed</h2><button class="btn xs" data-do="add">Add versions</button><input type="file" accept=".json" hidden><button class="x" data-do="close" aria-label="Close">×</button></div>
      <div class="vb"><div class="stage"></div><div class="story"></div></div>
      <div class="vf"><button class="btn" data-do="back" aria-label="Back one version">◀</button><button class="btn primary go" data-do="play">Play</button><button class="btn" data-do="next" aria-label="Forward one version">▶</button><input type="range" min="0" value="0" aria-label="Version"><span class="n"></span></div>`;
    document.body.appendChild(el);
    const DO = { back: () => step(-1), next: () => step(1), play: () => timer ? stop() : play(), close, add: () => el.querySelector("[type=file]").click(), why: saveWhy };
    el.addEventListener("click", e => { const b = e.target.closest("[data-do]"); if (b) DO[b.dataset.do](); });
    el.querySelector("[type=range]").addEventListener("input", e => { stop(); show(+e.target.value); });
    el.querySelector("[type=file]").addEventListener("change", e => { add(e.target.files[0]); e.target.value = ""; });
    document.addEventListener("keydown", e => {
      if (!el.classList.contains("on") || /TEXTAREA/.test(e.target.tagName)) return;
      const k = { ArrowLeft: DO.back, ArrowRight: DO.next, " ": DO.play, Escape: close }[e.key]; if (!k) return;
      e.preventDefault(); e.stopPropagation(); k();
    }, true);
  }

  const picture = v => shots[v] || (shots[v] = FS.getDoc(ref(v)).then(s => { const im = new Image(); im.src = s.exists() ? s.data().img : ""; return im.decode().then(() => im.src); }).catch(e => { delete shots[v]; throw e; }));
  async function show(i) {
    at = i; const x = list[i], mine = ++asked, away = x.also && !el.classList.contains("play"), stage = el.querySelector(".stage");
    el.querySelector("[type=range]").value = i; el.querySelector(".n").textContent = `${i + 1} of ${list.length}`;
    el.querySelector("[data-do=back]").disabled = i === 0; el.querySelector("[data-do=next]").disabled = i === list.length - 1;
    el.querySelector(".story").innerHTML = `<h3>${esc(x.title)}</h3><div class="when">Version ${x.v} · ${esc(fmtDate(x.date))}</div><div class="more"><h4>Here was the problem</h4>${x.problem ? `<p>${esc(x.problem)}</p>`
      : `<p class="hint">The change notes don't say. Do you remember?</p><textarea aria-label="What was the problem?"></textarea><button class="btn xs" data-do="why">Save</button>`}<h4 class="f">Here's how we fixed it</h4><p>${esc(x.fix)}</p></div>`;
    let src = ""; try { src = await picture(away ? x.also : x.pic); } catch (e) { console.warn("version picture", e); }
    if (mine !== asked) return;
    const was = stage.querySelector("img.new"), old = was && was.src !== src ? `<img src="${esc(was.src)}" alt="">` : "";
    stage.innerHTML = `<div class="page">${old}${src ? `<img class="${old ? "new" : "new still"}" src="${esc(src)}" alt="LeadMi version ${x.v}">` : `<div class="empty">Couldn't load this picture.</div>`}${(x.box || []).map(b => `<div class="spot" style="left:${+b.left}%;top:${+b.top}%;width:${+b.width}%;height:${+b.height}%"></div>`).join("")}${x.bubble && !away ? `<div class="say">${esc(x.bubble)}</div>` : ""}<div class="corner turn"><b>v${x.v}</b></div></div>`;
    if (list[i + 1]) picture(list[i + 1].pic).catch(() => {});
  }
  const step = d => { stop(); if (list[at + d]) show(at + d); };
  function stop() { const was = timer; clearTimeout(timer); timer = null; el.classList.remove("play"); el.querySelector(".go").textContent = "Play"; if (was && list[at].also) show(at); }
  function play() {
    if (!list.length) return;
    el.classList.add("play"); el.querySelector(".go").textContent = "Pause";
    const next = async i => { await show(i); if (!el.classList.contains("play") || at !== i) return; timer = setTimeout(() => list[i + 1] ? next(i + 1) : stop(), list[i].bubble ? READ : FLIP); };
    timer = 1; next(at === list.length - 1 ? 0 : at);
  }
  function close() { stop(); el.classList.remove("on"); }

  async function saveWhy() {
    const t = el.querySelector("textarea").value.trim(); if (!t) return;
    const was = list[at].problem; list[at].problem = t;
    try { await saveList([{ v: list[at].v, problem: t }]); show(at); } catch (e) { list[at].problem = was; toast("Couldn't save: " + e.message); }
  }
  const saved = async () => { const s = await FS.getDoc(ref("index")); return Object.values((s.exists() && s.data().list) || {}).sort((a, b) => a.v - b.v); };
  const saveList = xs => FS.setDoc(ref("index"), { list: Object.fromEntries(xs.map(x => [x.v, x])), updatedAt: Date.now() }, { merge: true });   // merge: only these versions change
  // A "problem" typed in here is kept when a file brings the same version again without one.
  async function add(file) {
    if (!file) return;
    try {
      const f = JSON.parse(await file.text()), fresh = f.list.map(x => { const y = Object.assign({}, x); if (!y.problem) delete y.problem; return y; });
      for (const [v, img] of Object.entries(f.pics)) await FS.setDoc(ref(v), { img, updatedAt: Date.now() });
      await saveList(fresh);
      list = await saved(); shots = {}; toast(`${f.list.length} versions added`); start();
    } catch (e) { console.warn("add versions", e); toast("Couldn't add that file: " + e.message); }
  }
  function start() {
    el.querySelector("[type=range]").max = Math.max(0, list.length - 1);
    if (list.length) return show(Math.min(at, list.length - 1));
    el.querySelector(".story").innerHTML = `<p class="hint">No versions yet. Use Add versions, at the top.</p>`;
  }
  async function open() {
    if (!el) build();
    el.classList.add("on"); el.querySelector(".go").focus();
    try { list = await saved(); start(); }
    catch (e) { console.warn("versions", e); el.querySelector(".story").innerHTML = `<p class="hint">Couldn't load the versions: ${esc(e.message)}</p>`; }
  }
  root.LMVersions = { open };
})(window);
