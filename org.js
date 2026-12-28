/* LeadMi: one ladder for every tab.
   Bench Plan, Certifications, Sales and Closer stores all show the same levels, with the same cards in the same order:
     the whole company (a card per Director) > one Director (a card per District Manager) > one District Manager (a card per store) > one store, opened.
   Where you are lives in one place (PLACE in index.html), so switching tabs keeps the level and the store; only what the cards say changes.
   A tab hands in what its cards say and what its opened store shows; this file draws the rest. */
(function (root) {
  "use strict";
  const NODO = "No Director of Operations", NODM = "No District Manager";
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // C-stores go by a code (PQS05, STS), not a number: C-stores and car washes are both numbered from 1
  const strip = n => /^[A-Z]{3}\d*$/.test(String(n)) ? String(n) : String(n == null ? "" : n).replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const G = {   // index.html's globals, read late (this file loads before some of them are set)
    session() { try { return typeof SESSION !== "undefined" ? SESSION : null; } catch (e) { return null; } },
    seesAll() { try { return typeof seesAll === "function" ? seesAll() : true; } catch (e) { return true; } },
    place() { try { return typeof PLACE !== "undefined" && PLACE ? PLACE : {}; } catch (e) { return {}; } },
    aliases() { try { return (typeof config !== "undefined" && config && config.storeAliases) || {}; } catch (e) { return {}; } },
    tab() { try { return typeof currentTab !== "undefined" ? currentTab : ""; } catch (e) { return ""; } },
  };
  // a payroll / punch store number -> the FindMi number the rest of the app uses
  function numOf(n, known) {
    n = strip(n); if (!n || known[n]) return n;
    const al = strip(G.aliases()[n]); return al && known[al] ? al : n;
  }
  function inScope(num) {
    const S = G.session();
    if (!S || G.seesAll() || !S.stores) return true;
    return S.stores.has(num) || S.stores.has(String(num));
  }

  /* ---------- the stores and the tree ---------- */
  let memo = { key: null, list: [] };
  // Every store this person can see: FindMi's (through LM.stores) plus any store that only shows up in the punches.
  function every() {
    const LM = root.LM || {}, known = LM.stores || {}, people = LM.people || {}, S = G.session(), C = root.LMCStore;
    const key = [Object.keys(known).length, Object.keys(people).length, S ? (S.email || "") + (S.role || "") + (S.stores ? S.stores.size : "*") : "-", G.seesAll(), C ? C.key() : ""].join("|");
    if (memo.key === key && memo.list.length) return memo.list;
    const out = {};
    Object.entries(known).forEach(([k, s]) => {
      const num = strip(s.num || k); if (!num || !inScope(num)) return;
      out[num] = { num, name: String(s.name || "").replace(/\s*·?\s*#\s*\d+\s*$/, "").trim() || "Store " + num,
        dm: s.dmName && s.dmName !== "Not in FindMi" ? s.dmName : NODM, do: s.doName || NODO };
    });
    Object.values(people).forEach(p => {
      if (!p || p.status === "inactive") return;
      const num = numOf(p.store, known); if (!num || out[num] || !inScope(num)) return;
      out[num] = { num, name: "Store " + num, dm: NODM, do: NODO, punchOnly: true };
    });
    // C-stores stand in the same tree, marked cs. They are in no list of BK stores (storeIndex, LM.stores), so BK's numbers never add them in.
    if (C) C.rows().forEach(r => { out[r.code] = { num: r.code, name: r.name, dm: r.dm || NODM, do: r.do || NODO, cs: true }; });
    const last = (x, none) => x === none ? 1 : 0;
    const list = Object.values(out).sort((a, b) => last(a.do, NODO) - last(b.do, NODO) || a.do.localeCompare(b.do)
      || last(a.dm, NODM) - last(b.dm, NODM) || a.dm.localeCompare(b.dm) || a.name.localeCompare(b.name) || a.num.localeCompare(b.num, undefined, { numeric: true }));
    memo = { key, list };
    return list;
  }
  /* The All / Fast food / C-store toggle. Fast food is Burger King and Subway; C-store is C-stores and car washes.
     It narrows every tab's tree at once, and with it what the cards add up. It never changes how a store is worked out.
     Only someone with both kinds of stores gets it; a browser tab starts on All and keeps its pick until it's closed. */
  const SHOW_KEY = "leadmi-show", KINDS = [["all", "All"], ["ff", "Fast food"], ["cs", "C-store"]];
  let show = "all", shown = { from: null, show: "", list: [] };
  try { const v = sessionStorage.getItem(SHOW_KEY); if (KINDS.some(k => k[0] === v)) show = v; } catch (e) {}
  const mixed = () => { const L = every(); return L.some(s => s.cs) && L.some(s => !s.cs); };
  const showing = () => show !== "all" && mixed() ? show : "all";
  function setShow(v) { show = v; try { sessionStorage.setItem(SHOW_KEY, v); } catch (e) {} }
  // the stores on screen: every one this person can see, narrowed by the toggle
  function stores() {
    const L = every(), k = showing(); if (k === "all") return L;
    if (shown.from !== L || shown.show !== k) shown = { from: L, show: k, list: L.filter(s => !!s.cs === (k === "cs")) };
    return shown.list;
  }
  // a link or search to a store the toggle is hiding turns the toggle back to All
  function reach(p) {
    const hit = s => p.store ? s.num === strip(p.store) : p.dm ? s.dm === p.dm : !p.do || s.do === p.do;
    if (!stores().some(hit) && every().some(hit)) setShow("all");
  }
  const toggle = () => mixed() ? `<div class="org-show"><div class="seg" role="group" aria-label="Which stores to show">${KINDS.map(([k, t]) => `<button type="button" data-orgshow="${k}" class="${k === showing() ? "on" : ""}" aria-pressed="${k === showing()}">${t}</button>`).join("")}</div></div>` : "";
  function storeByNum(num) { num = strip(num); return every().find(s => s.num === num) || null; }
  const node = (kind, name, list, extra) => Object.assign({ kind, name, stores: list, nums: new Set(list.map(s => s.num)) }, extra || {});
  function dosOf(list) { return [...new Set(list.map(s => s.do))]; }
  function dmsOf(list) { return [...new Set(list.map(s => s.dm))]; }
  function subOf(n) {
    const cs = n.stores.filter(s => s.cs).length, bk = n.stores.length - cs, st = [bk || !cs ? plural(bk, "store") : "", cs ? plural(cs, "C-store") : ""].filter(Boolean).join(" · ");
    // C-stores with nobody over them don't add a Director or District Manager to the count
    const named = (k, no) => new Set(n.stores.filter(s => !(s.cs && s[k] === no)).map(s => s[k])).size;
    if (n.kind === "all") return `${plural(named("do", NODO), "Director")} of Operations · ${st}`;
    if (n.kind === "do") return `${plural(named("dm", NODM), "District Manager")} · ${st}`;
    if (n.kind === "dm") return st;
    return "";
  }
  // The highest level this person can stand on: the office sees the whole company; a Director their own; a DM their district; a one-store GM their store.
  function floor() {
    const L = stores();
    if (G.seesAll() || !L.length) return "all";
    if (L.length === 1) return "store";
    if (dmsOf(L).length === 1) return "dm";
    if (dosOf(L).length === 1) return "do";
    return "all";
  }
  const RANK = { all: 0, do: 1, dm: 2, store: 3 };
  // Where you are, made to fit: names this person can't see are dropped, and you never stand above your floor.
  function place() {
    const L = stores(), P = G.place() || {}, fl = floor();
    let st = P.store ? L.find(s => s.num === strip(P.store)) : null;
    let dm = st ? st.dm : P.dm && L.some(s => s.dm === P.dm) ? P.dm : "";
    // two Directors can each have stores with no District Manager: stay under the one that was opened
    let dO = st ? st.do : dm && P.do && L.some(s => s.dm === dm && s.do === P.do) ? P.do : dm ? (L.find(s => s.dm === dm) || {}).do : P.do && L.some(s => s.do === P.do) ? P.do : "";
    if (dm && dO && !L.some(s => s.dm === dm && s.do === dO)) dO = (L.find(s => s.dm === dm) || {}).do || "";
    if (RANK[fl] >= RANK.do && !dO) dO = (L[0] || {}).do || "";
    if (RANK[fl] >= RANK.dm && !dm) dm = (L.find(s => s.do === dO) || L[0] || {}).dm || "";
    if (fl === "store" && !st) st = L[0] || null;
    const level = st ? "store" : dm ? "dm" : dO ? "do" : "all";
    return { level, floor: fl, do: dO || "", dm: dm || "", store: st ? st.num : "", storeRow: st };
  }
  const soloDm = p => p.do === NODO && !!p.dm && p.dm !== NODM;   // a District Manager with no Director over them
  // the nodes at a place: the one in focus, the ones above it, and the cards under it
  function at(p) {
    p = p || place();
    const L = stores(), all = node("all", "All Directors", L);
    const doN = p.do ? node("do", p.do, L.filter(s => s.do === p.do)) : null;
    const dmN = p.dm ? node("dm", p.dm, L.filter(s => s.dm === p.dm && (!p.do || s.do === p.do))) : null;
    // A District Manager with no Director stands on the Directors' row, straight under the company. Only stores with neither get a "No Director" card.
    const doCards = L => dosOf(L).flatMap(d => { const mine = L.filter(s => s.do === d), own = d === NODO ? mine.filter(s => s.dm !== NODM) : [], rest = mine.filter(s => !own.includes(s));
      return (rest.length ? [node("do", d, rest)] : []).concat(dmsOf(own).map(m => node("dm", m, own.filter(s => s.dm === m), { do: d }))); });
    const kidsOf = n => n.kind === "all" ? doCards(n.stores)
      : n.kind === "do" ? dmsOf(n.stores).map(d => node("dm", d, n.stores.filter(s => s.dm === d), { do: n.name }))
      : n.kind === "dm" ? n.stores.map(s => node("store", s.name, [s], { num: s.num, row: s, do: s.do, dm: s.dm })) : [];
    const focus = p.level === "store" ? dmN || doN || all : p.level === "dm" ? dmN : p.level === "do" ? doN : all;
    const above = [];
    if (RANK[p.floor] === 0 && p.level !== "all") above.push(all);
    if (doN && !soloDm(p) && RANK[p.floor] <= 1 && RANK[p.level] > 1) above.push(doN);
    if (dmN && p.level === "store" && RANK[p.floor] <= 2) above.push(dmN);
    return { place: p, all, focus, above, kids: kidsOf(focus), here: p.level === "store" ? node("store", p.storeRow.name, [p.storeRow], { num: p.storeRow.num, row: p.storeRow, do: p.do, dm: p.dm }) : focus };
  }
  // the stores (FindMi numbers) under where you are
  function here() { return at().here.stores; }

  /* ---------- moving ---------- */
  const listeners = {};
  function placeOf(n) {
    if (!n || n.kind === "all") return { do: "", dm: "", store: "" };
    if (n.kind === "do") return { do: n.name, dm: "", store: "" };
    if (n.kind === "dm") return { do: n.do || (n.stores[0] || {}).do || "", dm: n.name, store: "" };
    return { do: n.do, dm: n.dm, store: n.num };
  }
  function go(p) {
    p = Object.assign({ do: "", dm: "", store: "" }, p || {});
    reach(p);
    try { if (typeof savePlace === "function") savePlace(p); } catch (e) { console.warn("place", e); }
    const t = G.tab(), fn = listeners[t];
    if (fn) fn(p);
  }
  function on(tab, fn) { listeners[tab] = fn; }

  /* ---------- drawing ---------- */
  const enc = p => esc(JSON.stringify(placeOf(p)));
  function pill(n) { return `<div class="anc" tabindex="0" role="button" data-orgp="${enc(n)}"><span class="kind ${n.kind === "all" ? "vp" : n.kind}">${n.kind === "all" ? "All" : n.kind.toUpperCase()}</span>${esc(n.name)}</div>`; }
  function leafHead(n, label) {
    const k = n.kind === "all" ? "vp" : n.kind;
    return `<div class="lh"><span class="kind ${k}">${label || (n.kind === "all" ? "All" : n.kind === "store" ? "Store" : n.kind.toUpperCase())}</span><div class="grow"><div class="ttl">${esc(n.name)}${n.kind === "store" && !csOnly(n) ? ` <span class="org-num">#${esc(n.num)}</span>` : ""}</div></div></div>`;
  }
  /* opts:
       card(n)   -> what a card under the focus says (HTML)
       focus(n)  -> what the card in focus says (HTML)
       chip(n)   -> a short status for a store in the row above an opened store (HTML)
       panel(n)  -> the opened store (HTML); its action items go first
       leafClass -> extra class on every card
       below     -> HTML under the cards when no store is open (a table, a list)  */
  // "Up one level": store > its District Manager > its Director > the whole company, never above your own level.
  function upBtn(A) {
    const p = A.place; if (RANK[p.level] <= RANK[p.floor]) return "";
    const to = p.level === "store" ? { do: p.do, dm: p.dm, store: "" } : p.level === "dm" && !soloDm(p) ? { do: p.do, dm: "", store: "" } : { do: "", dm: "", store: "" };
    const name = p.level === "store" ? p.dm : p.level === "dm" && !soloDm(p) ? p.do : "All Directors";
    return `<div class="org-upbar"><button type="button" class="org-up" data-orgp="${esc(JSON.stringify(to))}" aria-label="Up one level, to ${esc(name)}"><span class="org-up-ar" aria-hidden="true">↑</span><span><b>Up one level</b><span class="org-up-to">${esc(name)}</span></span></button></div>`;
  }
  const csOnly = n => !!(n && n.stores.length && n.stores.every(s => s.cs));
  // A tab's own words only ever cover its BK stores. C-stores have their own words (cstore.js) until their formulas arrive.
  function withCs(opts) {
    const o = Object.assign({}, opts || {}), C = root.LMCStore; if (!C) return o;
    const bkOf = n => { const L = n.stores.filter(s => !s.cs); return L.length === n.stores.length ? n : Object.assign({}, n, { all: n.stores, stores: L, nums: new Set(L.map(s => s.num)) }); };
    const wrap = (f, mine, open) => n => csOnly(n) ? mine(n, open) : `${f ? f(bkOf(n)) || "" : ""}${n.stores.some(s => s.cs) ? C.note(n, open) : ""}`;
    o.card = wrap(o.card, C.card); o.focus = wrap(o.focus, C.card, true);
    const chip = o.chip, panel = o.panel;
    o.chip = n => csOnly(n) ? "" : chip ? chip(n) : ""; o.panel = n => csOnly(n) ? C.panel(n) : panel ? panel(n) : "";
    return o;
  }
  // true where everything on screen is C-stores: a tab then draws this ladder alone, without its BK numbers on top
  const atCs = () => stores().length > 0 && csOnly(at().here);
  // the whole view for a tab standing on C-stores
  function csView(el) { const S = root.LeadMiStaffing; if (S && S.csHold && S.csHold(el)) return; const h = chart({}); el.innerHTML = el.closest(".stf") ? h : `<div class="stf">${h}</div>`; bind(el); if (S && S.csBind) S.csBind(el); }   // .stf: Bench Plan's boxes and cards, on every tab
  function chart(opts) {
    const A = at(), p = A.place, o = withCs(opts);
    const cls = o.leafClass ? " " + o.leafClass : "";
    if (!stores().length) return `<div class="empty">${esc(o.empty || "No stores yet.")}</div>`;
    if (p.level === "store") {
      const sibs = p.floor === "store" ? [] : A.kids;
      return `${toggle()}${upBtn(A)}<div class="org org-at-store">
        ${A.above.length ? `<nav class="org-crumbs" aria-label="Where you are">${A.above.map(pill).join('<span class="org-sep">›</span>')}</nav>` : ""}
        ${sibs.length > 1 ? `<div class="org-chips" role="list">${sibs.map(n => `<button type="button" role="listitem" class="org-chip${n.num === p.store ? " on" : ""}" data-orgp="${enc(n)}" aria-current="${n.num === p.store}"><b>${esc(n.name)}</b>${csOnly(n) ? "" : ` <span class="org-num">#${esc(n.num)}</span>`}${o.chip ? `<span class="org-chipst">${o.chip(n) || ""}</span>` : ""}</button>`).join("")}</div>` : ""}
        <section class="org-panel" id="orgPanel" aria-label="${esc(A.here.name)}">${o.panel ? o.panel(A.here) : ""}</section></div>`;
    }
    const f = A.focus, cards = A.kids.map(n => `<div class="leaf org-leaf${cls}" tabindex="0" role="button" data-orgp="${enc(n)}">${leafHead(n)}${n.kind !== "store" ? `<div class="sub">${esc(subOf(n))}</div>` : ""}${o.card ? o.card(n) : ""}</div>`).join("");
    const sorts = f.kind === "dm" || /class="dmc|data-cssales/.test(cards);   // cardsort.js: a District Manager's stores, and any row of cards with dmcard.js's lines (C-store traffic draws its own later)
    return `${toggle()}${upBtn(A)}<div class="chart org">
      ${A.above.length ? `<div class="ancestors">${A.above.map(pill).join('<div class="anc-link"></div>')}</div>` : ""}
      <div class="focus"><div class="fh"><span class="kind ${f.kind === "all" ? "vp" : f.kind}">${f.kind === "all" ? "All" : f.kind.toUpperCase()}</span><div class="grow"><div class="ttl">${esc(f.name)}</div><div class="sub">${esc(subOf(f))}</div></div></div>
        ${o.focus ? o.focus(f) : ""}</div>
      <div class="stem"></div><div class="roots-wrap"><div class="roots"${sorts ? ` data-sortable="${f.kind}:${esc(f.name)}"` : ""}>${cards || '<div class="empty">Nothing here.</div>'}</div></div>
      ${o.below || ""}</div>`;
  }
  // The Sales tab reads Traffic while only C-stores are on screen: they go by transactions, not dollars.
  function tabName() {
    const b = document.querySelector('#tabs .tab[data-tab="home"]'); if (!b) return; const cs = atCs();
    b.lastChild.textContent = cs ? "Traffic" : "Sales"; b.title = cs ? "Transactions by C-store" : "Sales forecast and suggested hours by store";
  }
  // Store cards in a row: names and managers take as much room on every card as on the tallest, so each line below is at the same height on all of them.
  function level(el) {
    el.querySelectorAll(".roots").forEach(R => [".lh", ".org-who"].forEach(q => { const L = [...R.querySelectorAll(`:scope > .org-leaf > ${q}`)]; L.forEach(x => { x.style.minHeight = ""; }); if (R.children[1] && R.children[1].offsetTop !== R.children[0].offsetTop) return;   // a phone stacks them: no card is beside another
      const h = L.map(x => x.offsetHeight), m = Math.max(0, ...h); if (h.some(v => v !== m)) L.forEach(x => { x.style.minHeight = m + "px"; }); }));
  }
  if (root.document && root.addEventListener) { root.addEventListener("resize", () => level(document)); if (document.fonts) document.fonts.ready.then(() => level(document)); }
  // Clicks on any card, pill or chip move you there (and Enter / Space do too).
  function bind(el) {
    if (!el) return; tabName();
    const hd = document.querySelector("body > header, header");   // the Up button sticks just under the app header
    if (hd) document.documentElement.style.setProperty("--lm-hdr", (getComputedStyle(hd).position === "sticky" ? Math.round(hd.getBoundingClientRect().height) : 0) + "px");
    if (root.LMCSales) root.LMCSales.fill(el); if (root.LMCForecast) root.LMCForecast.fill(el); if (root.LMGm) root.LMGm.fill(el); if (root.LMCsPlan) root.LMCsPlan.fill(el);
    el.querySelectorAll("[data-orgshow]").forEach(b => b.addEventListener("click", () => { setShow(b.dataset.orgshow); const t = G.tab(), fn = listeners[t]; if (fn) fn(place());
      const again = [...document.querySelectorAll(`[data-orgshow="${show}"]`)].find(x => x.offsetParent); if (again) again.focus({ preventScroll: true }); }));
    el.querySelectorAll("[data-orgp]").forEach(t => {
      const goT = e => { if (e && root.LMSort && root.LMSort.click(e)) return;   // a number on a store card sorts the stores (cardsort.js)
        if (e && e.type === "click" && e.target && e.target.closest("a, input, select, textarea, label, button:not([data-orgp])")) return;
        if (e && e.type === "click" && e.target.closest("[data-tip]") && e.target.closest("[data-tip]") !== t && matchMedia("(hover: none)").matches) return;   /* phones: a tap on a number shows its tip; tap the card's name to open it */
        let p = {}; try { p = JSON.parse(t.dataset.orgp); } catch (x) {} go(p); if (p.store) reveal(); };
      t.addEventListener("click", goT);
      if (t.tagName !== "BUTTON") t.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); goT(e); } });
    });
    level(el);
    const top = root.LMSort && el.querySelector(".org > .focus");   // the big card's lines sort the row under it
    if (top) { top.addEventListener("click", e => root.LMSort.click(e)); top.addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && root.LMSort.click(e)) e.preventDefault(); }); }
    if (root.LMSort) root.LMSort.dress(el);
  }
  // after opening a store, make sure its action items are on screen
  function reveal() {
    setTimeout(() => {
      const el = document.querySelector(".org-at-store"); if (!el) return;
      const hd = document.querySelector("body > header, header"), top = el.getBoundingClientRect().top - (hd ? hd.getBoundingClientRect().height : 0) - 8;
      if (top < 0 || top > window.innerHeight * .35) window.scrollBy({ top, behavior: "smooth" });
    }, 30);
  }
  /* A store's action items, short and bold with the why on hover. Each kind has its own line and every line is always there, so nothing
     moves from store to store. rows: [[label, items, what to say with none]]; an item is { text, tone: "bad"|"warn"|"ok", tip } or ready HTML. */
  function lines(rows) {
    const one = i => typeof i === "string" ? i : `<span class="org-act ${i.tone || "bad"}${i.tip ? " tmtip" : ""}"${i.tip ? ` tabindex="0" data-tip="${esc(i.tip)}"` : ""}>${i.text}</span>`;
    return `<div class="org-lines" style="--rows:${Math.ceil(rows.length / 2)}">${rows.map(([label, items, none]) => `<div class="org-ln"><span>${label}</span><div>${items.filter(Boolean).map(one).join("") || none || "–"}</div></div>`).join("")}</div>`;
  }
  // a card's badge ("Turnover 12% in 15 wks") on a line that already has that label
  const bare = (html, label) => String(html || "").replace(`>${label}`, ">").replace(/>([a-z])/, (m, c) => ">" + c.toUpperCase());

  /* ---------- hover tips on a card ----------
     A card's number, broken down one level: a District Manager's card by store, a Director's by District Manager,
     the company's by Director. Only stores already on the card, so nobody sees a store they can't open. */
  function groups(n) {
    const L = (n && n.stores) || [];
    if (!n || n.kind === "dm" || n.kind === "store") return L.map(s => ({ name: s.cs ? s.name : `${s.name} #${s.num}`, stores: [s], nums: new Set([s.num]) }));
    const key = n.kind === "do" ? "dm" : "do";
    return [...new Set(L.map(s => s[key]))].map(k => { const G = L.filter(s => s[key] === k); return { name: k, stores: G, nums: new Set(G.map(s => s.num)) }; });
  }
  // The stores behind a number on a hover: "#101, #205". A C-store without a number in its name (a car wash, a travel stop) goes by its name.
  // more(store): a word after its number, or left out
  const nums = (L, more) => L.map(s => (s.cs ? s.name.replace(/^Paradise Quick Stop\s*(?=#)/i, "") : "#" + s.num) + (more ? " " + more(s) : "")).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).join(", ");
  /* One line per group, worst first: f(group) -> { v: how bad (bigger first), t: the words } or null to leave it out.
     head goes on top, foot at the bottom; past max lines the rest is summed up as "and N more". */
  function tipLines(n, f, head, foot, max) {
    max = max || 12;
    const rows = groups(n).map(g => { const r = f(g); return r ? Object.assign({ name: g.name }, r) : null; }).filter(Boolean).sort((a, b) => b.v - a.v || a.name.localeCompare(b.name));
    const out = [].concat(head || [], rows.slice(0, max).map(r => r.t ? `• ${r.name}: ${r.t}` : `• ${r.name}`));
    if (rows.length > max) out.push(`• and ${rows.length - max} more`);
    return out.concat(foot || []).filter(Boolean).join("\n");
  }
  const tipAttr = t => t ? ` tabindex="0" data-tip="${esc(t)}"` : "";

  /* ---------- red or green ----------
     The one rule for the two percentages every tab shows. Both judge the rounded number on screen, so a "-10%" is never
     red in one place and green in another.
       ideal(v): hours worked vs BK Ideal (0.05 = 5% over). Red past 3% over (too much labor) or past 10% under
                 (short on hours); green in between.
       ly(v):    sales vs last year. Green when level or up, red when down.
     Both return "ok", "bad", or "" with nothing to judge.
       idealGrade(v): good, medium or poor for the cards (dmcard.js). Medium is up to 5 points past the green range. */
  const IDEAL_OVER = 3, IDEAL_UNDER = 10, IDEAL_MEDIUM = 5, pctOf = v => v == null || !isFinite(v) ? null : Math.round(v * 100);
  root.LMTone = {
    ideal: v => { const p = pctOf(v); return p == null ? "" : p > IDEAL_OVER || p < -IDEAL_UNDER ? "bad" : "ok"; },
    idealGrade: v => { const p = pctOf(v); return p > IDEAL_OVER + IDEAL_MEDIUM || p < -IDEAL_UNDER - IDEAL_MEDIUM ? "poor" : p > IDEAL_OVER || p < -IDEAL_UNDER ? "medium" : "good"; },
    ly: v => { const p = pctOf(v); return p == null ? "" : p < 0 ? "bad" : "ok"; },
    idealRule: `Green is from ${IDEAL_UNDER}% under to ${IDEAL_OVER}% over.`,
    // what the number means, in words
    idealWhy: v => { const p = pctOf(v); return p == null ? "" : p > IDEAL_OVER ? "Too many hours for the sales. Cut hours where sales are slow." : p < -IDEAL_UNDER ? "Short on hours for the sales. Check that each shift was covered and everyone clocked in." : "Hours fit the sales."; },
  };

  root.LMOrg = { stores, every, setShow, reach, storeByNum, place, at, here, go, on, chart, atCs, csView, bind, reveal, lines, bare, placeOf, groups, nums, tipLines, tipAttr, NODO, NODM };
})(window);
