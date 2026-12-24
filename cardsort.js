/* LeadMi: click a number on a store card to put a District Manager's stores in that order.
   The lines on District Manager, Director and company cards (dmcard.js) work the same way: on a card in the row they sort that row, on the big card on top they sort the row under it.
   First click: highest first. Second: lowest first. Third: back to the usual order. Stores without that number go last either way.
   It works on every tab that draws its cards with org.js, and reads the numbers off the cards themselves, so a new line on a card sorts
   without any work here. Where the words change with the number ("2 short", "✓ Staffed"), the card says what to sort by:
     data-rank="short"  what the number is, the same on every card
     data-rankv="2"     the number (leave it out to read it from the text)
     data-rank0         a store whose card doesn't show it has none, so it counts as 0
     data-low           worst is the lowest number, so the first click is lowest first
     data-abs           sort by how far from 0, over or under */
(function (root) {
  "use strict";
  const MS = 1000, STAGGER = 200;   // the whole shuffle, and how much of it is cards setting off one after another
  const PICK = "[data-rank], .pill, .tmtip, .foot > span, .lbr > span, .meter > .pct";

  // "Inside sales last week $19,837" -> { key: "inside sales last week", v: 19837 }; null without a number
  // bold: the part of the text in bold, when that's the number ("2 years ago $30.2k")
  function read(text, bold) {
    const tidy = x => String(x || "").replace(/[−–]/g, "-").replace(/\s+/g, " ").trim(), all = tidy(text), b = tidy(bold);
    if (b && b !== all && all.includes(b)) { const n = read(b), at = all.lastIndexOf(b), w = read("0 " + all.slice(0, at) + " " + all.slice(at + b.length)); return n && { key: w.key === "#" ? n.key : w.key, v: n.v }; }
    const s = all;
    const m = s.match(/([+-]?)(\$?)(\d[\d,]*(?:\.\d+)?)(?:([KMB])\b)?(?:\/(\d[\d,]*(?:\.\d+)?))?(%?)/i); if (!m) return null;
    const num = x => +x.replace(/,/g, "");
    let v = num(m[3]) * ({ K: 1e3, M: 1e6, B: 1e9 }[(m[4] || "").toUpperCase()] || 1); if (m[5]) { if (!num(m[5])) return null; v /= num(m[5]); }
    const words = (s.slice(0, m.index) + " " + s.slice(m.index + m[0].length)).toLowerCase().replace(/[^a-z' ]/g, " ").replace(/\bperson\b/g, "people").replace(/s\b/g, "").replace(/ +/g, " ").trim();
    return { key: words || m[2] || m[6] || "#", v: m[1] === "-" ? -v : v };
  }
  // cards: [{ v, i }], v null without the number, i the usual place. dir: -1 highest first, 1 lowest first, 0 the usual order
  const order = (cards, dir) => cards.slice().sort((a, b) => !dir ? a.i - b.i : (a.v == null) - (b.v == null) || (a.v == null ? 0 : (a.v - b.v) * dir) || a.i - b.i);

  const bold = el => { const B = el.querySelectorAll("b"); return B.length === 1 ? B[0].textContent : ""; };
  // the numbers on a card -> [{ el, key, v, zero }]
  function metrics(card) {
    const L = [...card.querySelectorAll(card.classList.contains("focus") ? ".dmc [data-rank]" : PICK)].filter(el => {
      if (el.closest(".lh")) return false;
      if (el.dataset.rank) return true;
      if (el.closest("[data-rank]") || el.querySelector("[data-rank]")) return false;
      if (el.parentElement.closest(".lbr > span")) return false;   // "OT 3%" is one number, words and all
      if (el.matches(".lbr > span")) return el.matches(".pill") || !!el.querySelector("b, .pill");
      return !el.matches(".foot > span") || el.matches(".pill, .tmtip") || (!!el.querySelector("b") && !el.querySelector(PICK));
    });
    const out = [];
    L.forEach(el => {
      const d = el.dataset, r = d.rank && d.rankv != null ? { v: d.rankv === "" ? null : +d.rankv } : read(el.textContent, bold(el)); if (!r || r.v == null) return;
      let key = d.rank || r.key;
      if (/^v /.test(key)) { const foot = el.closest(".foot"), lead = foot && out.find(x => foot.contains(x.el)); if (lead) key = lead.key + " " + key; }   // "+3% vs LY" belongs to the number beside it
      if (!out.some(x => x.key === key)) out.push({ el, key, v: r.v, zero: "rank0" in d });
    });
    return out;
  }

  /* ---------- on the page ---------- */
  let now = { at: "", key: "", dir: 0, zero: false, abs: false };   // the card on top, and what the row under it is sorted by
  const still = () => root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const cardsOf = R => [...R.children].filter(c => c.classList.contains("org-leaf"));
  const topOf = R => { const c = R.closest(".org"); return c && c.querySelector(".focus"); };
  // where the arrow goes: in the card's margin beside a line's first or last number, so nothing on the line moves. Otherwise right after it
  function arrow(el) {
    if (el.closest(".dmc")) return "left";
    const line = el.closest(".foot, .lbr"); if (!line || el.matches(".pill")) return "in";
    const side = [...line.children].find(c => c.contains(el)); if (side !== el && side.children.length > 1) return "in";
    return side === line.firstElementChild ? "left" : side === line.lastElementChild ? "right" : "in";
  }
  // puts the cards in order and marks the number they're sorted by
  function apply(R, animate, done) {
    const on = now.dir && now.at === R.dataset.sortable, cards = cardsOf(R).map(el => ({ el, i: el._at, m: metrics(el) }));
    const top = topOf(R), all = top ? cards.concat({ el: top, m: metrics(top) }) : cards;
    const any = on && all.some(c => c.m.some(x => x.key === now.key));   // another tab's cards don't have it: leave them as they are
    all.forEach(c => {
      const hit = any ? c.m.find(x => x.key === now.key) : null; c.v = hit ? now.abs ? Math.abs(hit.v) : hit.v : now.zero ? 0 : null;
      c.m.forEach(x => { x.el.classList.add("srt"); if (!x.el.hasAttribute("tabindex")) x.el.tabIndex = 0;
        if (x === hit) { x.el.dataset.srt = now.dir < 0 ? "↓" : "↑"; x.el.dataset.srtat = arrow(x.el); } else { delete x.el.dataset.srt; delete x.el.dataset.srtat; } });
    });
    const next = order(cards, any ? now.dir : 0).map(c => c.el);
    if (next.some((el, k) => el !== cards[k].el)) shuffle(R, next, animate, done); else if (done) done();
    return next;
  }
  function shuffle(R, next, animate, done) {
    const mid = el => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
    const move = animate && !still() && !!next[0].animate, was = move ? new Map(next.map(el => [el, mid(el)])) : null;
    next.forEach(el => R.appendChild(el));
    if (!move) { if (done) done(); return; }
    const STEPS = 12, runs = [];
    next.forEach((el, k) => {
      const a = was.get(el), b = mid(el), dx = a[0] - b[0], dy = a[1] - b[1]; if (Math.abs(dx) + Math.abs(dy) < 1) return;
      const tilt = (dx > 0 ? -1 : 1) * 2.5, lift = 14;   // each card is picked up, carried over and set down
      const frames = Array.from({ length: STEPS + 1 }, (_, s) => { const t = s / STEPS, up = Math.sin(Math.PI * t); return { transform: `translate(${(dx * (1 - t)).toFixed(1)}px,${(dy * (1 - t) - lift * up).toFixed(1)}px) scale(${(1 + .05 * up).toFixed(3)}) rotate(${(tilt * up).toFixed(2)}deg)` }; });
      el.style.zIndex = next.length - k;   // the ones headed for the top pass over the rest
      runs.push(el.animate(frames, { duration: MS - STAGGER, delay: STAGGER * k / Math.max(1, next.length - 1), easing: "cubic-bezier(.5,0,.2,1)", fill: "backwards" }));
    });
    R.style.pointerEvents = "none";   // no hover tips popping up from cards sliding under the mouse, and a double click counts once
    Promise.all(runs.map(r => r.finished)).catch(() => {}).then(() => { R.style.pointerEvents = ""; next.forEach(el => { el.style.zIndex = ""; }); if (done) done(); });
  }
  // org.js asks this first on every click or Enter on a card: true when it was on a number, so the store doesn't open
  function click(e) {
    const el = e.target.closest && e.target.closest(".srt"), top = el && el.closest(".focus"), R = el && (top ? top.closest(".org").querySelector("[data-sortable]") : el.closest("[data-sortable]")); if (!R) return false;
    const m = metrics(top || el.closest(".org-leaf")).find(x => x.el === el); if (!m) return false;
    const abs = "abs" in el.dataset, first = "low" in el.dataset ? 1 : -1, same = now.at === R.dataset.sortable && now.key === m.key && now.abs === abs && now.dir;
    now = { at: R.dataset.sortable, key: m.key, dir: !same ? first : now.dir === first ? -first : 0, abs,
      zero: m.zero || (!!top && cardsOf(R).some(c => metrics(c).some(x => x.key === m.key && x.zero))) };
    const keys = e.type === "keydown", tip = root.lmTip, touch = root.matchMedia("(hover: none)").matches;
    // by keyboard or touch the number's tip comes back once its card has landed, if it's still on screen
    const next = apply(R, true, () => { if (!tip || !el.dataset.tip || !(keys || touch) || !el.isConnected) return; const r = el.getBoundingClientRect(); if (r.top >= 0 && r.bottom <= root.innerHeight) tip.show(el); });
    if (keys) el.focus({ preventScroll: true });
    if (tip && !still()) setTimeout(tip.hide, 0);
    const what = R.querySelector(".kind.store") ? "Stores" : "Cards";
    say(now.dir ? `${what} sorted ${now.dir < 0 ? "highest" : "lowest"} first. First is ${name(next[0])}.` : `${what} back in their usual order.`);
    return true;
  }
  const name = c => { const t = c && c.querySelector(".ttl"); return t ? t.textContent.trim() : ""; };
  let live = null;
  function say(t) {   // for screen readers
    if (!live) { live = root.document.createElement("div"); live.setAttribute("aria-live", "polite"); live.style.cssText = "position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)"; root.document.body.appendChild(live); }
    live.textContent = t;
  }
  // called when cards are drawn, and again when a card's numbers arrive later: numbers become clickable and the sort in use is kept
  function dress(el) {
    if (!el) return;
    (el.matches("[data-sortable]") ? [el] : [...el.querySelectorAll("[data-sortable]")]).forEach(R => {
      cardsOf(R).forEach((c, i) => { if (c._at == null) c._at = i; });
      if (now.at !== R.dataset.sortable) now = { at: R.dataset.sortable, key: "", dir: 0, zero: false, abs: false };   // each District Manager opens in the usual order
      apply(R, false);
    });
  }
  if (root.document) {
    const st = root.document.createElement("style");
    st.textContent = `.leaf .srt,.focus .srt{cursor:pointer;position:relative} .leaf .srt:not(.pill){padding-block:3px;margin-block:-3px}
      .leaf .srt:hover:not(.pill),.leaf .srt[data-srt]:not(.pill){color:var(--navy,#251d7f)} .srt.pill:hover,.srt.pill[data-srt]{box-shadow:0 0 0 1.5px currentColor}
      .leaf .srt[data-srt]::after{content:" " attr(data-srt);font-weight:800;color:var(--navy,#251d7f)} .leaf .srt.pill[data-srt]::after{color:inherit}
      .leaf .srt[data-srtat=left]::after,.leaf .srt[data-srtat=right]::after{content:attr(data-srt);position:absolute;top:3px;left:-10px;text-decoration:none}
      .leaf .srt[data-srtat=right]::after{left:auto;right:-10px}
      .dmc .srt.pill{position:static} .dmc .srt.pill[data-srt]::after{content:attr(data-srt);position:absolute;top:4px;left:-10px;font-weight:800;color:var(--navy,#251d7f)}
      @media (max-width:760px){.leaf .foot .srt[data-srtat=right]::after{right:auto;left:-10px}}`;
    root.document.head.appendChild(st);
  }
  root.LMSort = { read, order, metrics, click, dress };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMSort;
})(typeof window !== "undefined" ? window : globalThis);
