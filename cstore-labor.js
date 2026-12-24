/* LeadMi: how many hours a C-store needs, by the hour, and tuning it from stores an admin picks.
   C-store labor follows transactions, not dollars. Every hour a store is open (an average of 1 transaction or more),
   it needs a minimum number of people on the floor, plus one more person for every N transactions in that hour:
       hours a week = 7 × the sum over open hours of (minimum + transactions that hour ÷ N)
   Fitted on real hourly counts and Paycom punches, Dec 2025 – Dec 2026: minimum 1 and N about 20 matched people on the
   clock hour by hour (it explains about 60% of the hour-to-hour swings) and weekly hours store by store.

   Tuning: an all-stores admin picks 2 to 4 stores that run well and 2 to 4 that don't (Settings → Tune C-store labor).
   "Auto-tune" sets N so the well-run stores' goals add up to the hours they actually work; the others show how far off they are.
   Before and after goals show for every store before anything is saved. A picked store whose punches are thin, short of
   one person per open hour, or look auto-filled (autofill.js) is flagged, since its hours may not be what it really works.

   Reads: the traffic and punch records the C-store import saved (cstore-sales.js reads and keeps them). Saves config/cstore_labor
   { min, per, well: [codes], poor: [codes], at, by, byName }. No pay, no names. */
(function (root) {
  "use strict";
  const DEF = { min: 1, per: 20 }, PICK_MIN = 2, PICK_MAX = 4;
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }), n0 = v => v == null || !isFinite(v) ? "–" : nf.format(Math.round(v));
  const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const day = iso => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const pct = v => { const r = Math.round(v * 100); return (r > 0 ? "+" : r < 0 ? "−" : "") + Math.abs(r) + "%"; };

  /* ---------- the formula (also used by the tests) ---------- */
  const setting = c => ({ min: +(c || {}).min > 0 ? +c.min : DEF.min, per: +(c || {}).per > 0 ? +c.per : DEF.per });
  const openHours = h => h.filter(v => v >= 1).length;
  // h: average transactions in each hour of the day
  function need(h, s) { let t = 0; h.forEach(v => { if (v >= 1) t += s.min + v / s.per; }); return 7 * t; }
  /* N so the well-run stores' goals add up to what they work: 7·Σtx = (worked − 7·min·open)·N.
     null when they work no more than the minimum alone. */
  function fit(stores, min) {
    let tx = 0, room = 0;
    stores.forEach(s => { const o = s.h.filter(v => v >= 1); tx += 7 * o.reduce((a, v) => a + v, 0); room += s.wk - 7 * min * o.length; });
    if (!(room > 0) || !(tx > 0)) return null;
    return Math.min(80, Math.max(4, Math.round(tx / room * 2) / 2));
  }
  // one store's punch records (sales.js csPunchDocs) between two days -> hours a week, and how whole the punches are
  function worked(docs, from, to) {
    let hours = 0; const days = new Set();   // days someone worked: a store open every day has punches every day
    docs.forEach(d => { if (!d) return; Object.entries(d.punches || {}).forEach(([md, s]) => {
      const date = d.year + "-" + md; if (date < from || date > to || s == null) return;
      String(s).split(";").forEach(x => { if (!x) return; const p = x.split(","); if (p[4] === "M" || !(+p[3] > 0)) return; hours += +p[3]; days.add(date); });   // M: above the store
    }); });
    const span = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
    return { wk: days.size ? hours / days.size * 7 : 0, days: days.size, span, cover: span ? days.size / span : 0 };
  }
  // what to warn about before trusting a store's hours
  function flags(st) {
    const F = [];
    if (!st.p || st.p.days < 28) F.push({ k: "none", t: "Hardly any punches", tip: "Too few punches loaded to say what this store works." });
    else {
      if (st.p.cover < 0.85) F.push({ k: "thin", t: "Punches missing", tip: `Punches on ${n0(st.p.days)} of ${n0(st.p.span)} days.` });
      if (st.p.wk < 7 * st.open * 0.95) F.push({ k: "short", t: "Fewer hours than open", tip: `${n0(st.p.wk)} hours a week can't cover ${n0(7 * st.open)} open hours with one person, so some time isn't on the clock.` });
    }
    if (st.auto >= 0.3) F.push({ k: "auto", t: "Clock times look auto-filled", tip: `${Math.round(st.auto * 100)}% of its hours come from people whose clock times look filled in by Paycom. The hours may be right; the times aren't real clock-ins.` });
    return F;
  }

  /* ---------- reading ---------- */
  let CFG = null;
  const cfgLoad = () => CFG ? Promise.resolve(CFG) : FS.getDoc(FS.doc(FS.db, "config", "cstore_labor")).then(s => CFG = (s.exists() && s.data()) || {}).catch(() => CFG = {});
  const nameOf = code => { const r = root.LMCStore && LMCStore.find(code); return String((r && (r.name || r.storeName)) || code).replace(/^Paradise Quick Stop\s*/i, "Quick Stop "); };
  // every C-store with traffic: { code, name, h, day, from, to, open, p: worked(), auto }
  async function stores() {
    const X = root.LMCSales; if (!X) return [];
    const W = await X.whole(), T = W.cstoreTraffic || {}, P = W.cstorePunches || {}, codes = Object.keys(T.stores || {}).sort();
    const D = await X.load(codes, ["2024", "2025", "2026", "2027"].filter(y => codes.some(c => { const s = ((W.cstore || {}).stores || {})[c]; return s && y >= s.from.slice(0, 4) && y <= s.to.slice(0, 4); })));
    const tr = await X.traffic(codes, D);
    return Promise.all(codes.filter(c => tr[c]).map(async c => {
      const t = tr[c], has = (P.stores || {})[c], docs = [];
      if (has) for (let y = +t.from.slice(0, 4); y <= +t.to.slice(0, 4); y++) if (y >= +has.from.slice(0, 4) && y <= +has.to.slice(0, 4)) docs.push(await X.readDoc(c + "_" + y + "_punches", (P.yearAt || {})[y] || 0).catch(() => null));
      const p = docs.some(Boolean) ? worked(docs, t.from, t.to) : null;
      let auto = 0; try { const A = root.LMAuto && LMAuto.csFind(docs.filter(Boolean), t.to); auto = (A && A[c] && A[c].share) || 0; } catch (e) {}
      const st = { code: c, name: nameOf(c), h: t.h, day: t.day, from: t.from, to: t.to, open: openHours(t.h), p, auto };
      st.wk = p ? p.wk : null; st.flags = flags(st); return st;
    }));
  }

  /* ---------- the Settings window ---------- */
  const UI = { open: false, list: [], saved: DEF, s: DEF, pick: {}, msg: "" };
  const canTune = () => typeof root.isAllAdmin === "function" && root.isAllAdmin();
  const $ = id => document.getElementById(id);
  async function open() {
    if (!canTune()) { if (root.toast) toast("Only an all-stores admin can tune C-store labor."); return; }
    UI.open = true; UI.msg = ""; draw('<p class="hnote">Reading C-store traffic and punches…</p>');
    try {
      const [c, L] = await Promise.all([cfgLoad(), stores()]);
      UI.saved = setting(c); UI.s = Object.assign({}, UI.saved); UI.list = L; UI.pick = {};
      (c.well || []).forEach(k => UI.pick[k] = "well"); (c.poor || []).forEach(k => UI.pick[k] = "poor");
      render();
    } catch (e) { console.warn("C-store labor", e); draw('<p class="hnote">Couldn\'t read C-store traffic and punches. Reload to try again.</p>'); }
  }
  function draw(inner) {
    let m = $("csLabModal");
    if (!m) { m = document.createElement("div"); m.id = "csLabModal"; m.className = "tmback"; document.body.appendChild(m); m.addEventListener("click", click); m.addEventListener("input", input); m.addEventListener("change", input); }
    m.innerHTML = `<div class="tmbox" role="dialog" aria-label="Tune C-store labor" style="max-width:1100px">
      <div class="tmtop" style="display:flex;align-items:center;gap:10px"><h3 style="margin:0">Tune C-store labor</h3><span style="flex:1"></span><button class="btn" data-csclose>Close</button></div>${inner}</div>`;
  }
  const picked = k => UI.list.filter(s => UI.pick[s.code] === k);
  function render() {
    if (!UI.list.length) return draw('<p class="hnote">No C-store traffic loaded yet. Load it under Sales → Import, then come back.</p>');
    const S = UI.s, B = UI.saved, well = picked("well"), poor = picked("poor"), changed = S.min !== B.min || S.per !== B.per;
    const row = s => {
      const now = need(s.h, B), after = need(s.h, S), w = s.wk, odd = s.flags.some(f => f.k === "none" || f.k === "short"), off = v => w && !odd ? `<span class="hmuted"> ${pct(v / w - 1)}</span>` : "";
      const fl = s.flags.map(f => `<span class="pill warn tmtip" tabindex="0" data-tip="${esc(f.tip)}">${esc(f.t)}</span>`).join(" ");
      const r = (k, l) => `<label style="white-space:nowrap"><input type="radio" name="cs_${esc(s.code)}" data-cspick="${esc(s.code)}" value="${k}"${(UI.pick[s.code] || "") === k ? " checked" : ""}> ${l}</label>`;
      return `<tr${UI.pick[s.code] === "well" ? ' style="background:rgba(22,163,74,.07)"' : UI.pick[s.code] === "poor" ? ' style="background:rgba(232,9,27,.05)"' : ""}>
        <td class="l" style="white-space:nowrap">${esc(s.name)}</td><td>${n0(s.day)}</td><td>${s.open}</td><td>${w == null ? "–" : n0(w)}</td>
        <td style="white-space:nowrap">${n0(now)}${off(now)}</td><td style="white-space:nowrap"><b>${n0(after)}</b>${off(after)}</td>
        <td style="white-space:nowrap">${r("well", "Runs well")} ${r("poor", "Doesn't")} ${r("", "Skip")}</td><td>${fl}</td></tr>`;
    };
    const sum = L => L.reduce((a, s) => a + (s.wk || 0), 0), gap = L => { const w = sum(L), g = L.reduce((a, s) => a + need(s.h, S), 0); return w ? g / w - 1 : null; };
    const warnPicks = well.concat(poor).filter(s => s.flags.length);
    const ready = well.length >= PICK_MIN && well.length <= PICK_MAX && poor.length >= PICK_MIN && poor.length <= PICK_MAX;
    const T = UI.list[0];
    draw(`<p class="hnote">Every hour a C-store is open, it needs <b>${S.min}</b> ${S.min === 1 ? "person" : "people"} on the floor, plus one more for every <b>${S.per}</b> transactions in that hour. Transactions are each store's real average day by hour, ${esc(day(T.from))} to ${esc(day(T.to))}; hours worked come from Paycom punches over the same days. Pay-at-the-pump and gas-only customers aren't counted.</p>
      <div style="display:flex;gap:24px;flex-wrap:wrap;align-items:center;margin:8px 0">
        <label class="htsl">Minimum people every open hour <input type="number" id="csMin" min="0.5" max="3" step="0.25" value="${S.min}" style="width:5em"></label>
        <label class="htsl">Transactions per extra person, each hour <input type="number" id="csPer" min="4" max="80" step="0.5" value="${S.per}" style="width:5em"></label>
        <span class="hnote">Saved: ${B.min} and ${B.per}.</span></div>
      <p class="hnote">Pick ${PICK_MIN} to ${PICK_MAX} stores that run well and ${PICK_MIN} to ${PICK_MAX} that don't (3 or 4 of each is steadier: one odd month at one store moves less). <b>Auto-tune</b> sets transactions per extra person so the well-run stores' goals add up to the hours they work.</p>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:6px 0 10px">
        <button class="btn primary" data-cstune ${ready ? "" : "disabled"}>Auto-tune from my picks</button>
        <span class="hnote">${well.length} run well · ${poor.length} don't${ready ? "" : ` · pick ${PICK_MIN}–${PICK_MAX} of each`}</span>
        ${well.length && poor.length ? `<span class="hnote">With these numbers: well-run stores ${gap(well) == null ? "–" : pct(gap(well))} vs what they work, the others ${gap(poor) == null ? "–" : pct(gap(poor))}.</span>` : ""}</div>
      ${UI.msg ? `<p class="hnote" style="color:var(--navy)"><b>${esc(UI.msg)}</b></p>` : ""}
      ${warnPicks.length ? `<p class="hnote tmwarn">Check before trusting: ${warnPicks.map(s => `${esc(s.name)} (${s.flags.map(f => esc(f.t.toLowerCase())).join(", ")})`).join("; ")}. Its hours may not be what it really works.</p>` : ""}
      <div class="tbl-wrap"><table class="t"><thead><tr><th class="l">Store</th><th>Transactions a day</th><th>Open hours</th><th>Works a week</th><th>Goal now</th><th>Goal after</th><th>Your pick</th><th>Data</th></tr></thead>
      <tbody>${UI.list.map(row).join("")}</tbody></table></div>
      <p class="hnote">Goals are hours a week. The % beside a goal is how far it is from what the store works now; it's left off where the punches can't be trusted.</p>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:10px"><button class="btn" data-csclose>Cancel</button><button class="btn primary" data-cssave ${changed || JSON.stringify(well.map(s => s.code)) !== JSON.stringify((CFG.well || [])) || JSON.stringify(poor.map(s => s.code)) !== JSON.stringify((CFG.poor || [])) ? "" : "disabled"}>Save for all C-stores</button></div>`);
  }
  function input(e) {
    const t = e.target;
    if (t.id === "csMin") { const v = +t.value; if (v > 0) { UI.s = Object.assign({}, UI.s, { min: v }); if (e.type === "change") render(); } }
    else if (t.id === "csPer") { const v = +t.value; if (v > 0) { UI.s = Object.assign({}, UI.s, { per: v }); if (e.type === "change") render(); } }
    else if (t.dataset && t.dataset.cspick && e.type === "change") { const k = t.value; if (k) UI.pick[t.dataset.cspick] = k; else delete UI.pick[t.dataset.cspick]; UI.msg = ""; render(); }
  }
  async function click(e) {
    const t = e.target;
    if (t.id === "csLabModal" || t.closest("[data-csclose]")) { UI.open = false; $("csLabModal").remove(); return; }
    if (t.closest("[data-cstune]")) {
      const well = picked("well").filter(s => s.wk), k = fit(well, UI.s.min);
      if (k == null) { UI.msg = `The well-run stores work no more than ${UI.s.min} per open hour, so there's nothing left for transactions. Lower the minimum or pick other stores.`; return render(); }
      UI.s = Object.assign({}, UI.s, { per: k }); UI.msg = `Set to ${k} transactions per extra person. Check the goals below, then save.`; return render();
    }
    if (t.closest("[data-cssave]")) {
      const S = typeof SESSION !== "undefined" ? SESSION : {}, doc = { min: UI.s.min, per: UI.s.per, well: picked("well").map(s => s.code), poor: picked("poor").map(s => s.code), at: Date.now(), by: String(S.email || ""), byName: String(S.name || "") };
      try { await FS.setDoc(FS.doc(FS.db, "config", "cstore_labor"), doc); CFG = doc; UI.saved = setting(doc); if (root.toast) toast(`Saved for all C-stores: ${doc.min} per open hour, +1 per ${doc.per} transactions`); render(); root.dispatchEvent(new Event("leadmi-cs-labor")); }
      catch (err) { if (root.toast) toast("Couldn't save: " + (root.fsErrorText ? fsErrorText(err) : err.message)); }
    }
  }
  // the saved goal for one store, for other pages: { hours, min, per } or null until traffic is loaded
  async function goal(code) { const [c, L] = await Promise.all([cfgLoad(), stores()]), s = L.find(x => x.code === code); return s ? { hours: need(s.h, setting(c)), ...setting(c) } : null; }

  const config = () => cfgLoad().then(setting);   // the saved rule: { min, per }
  root.LMCLabor = { config, need, fit, worked, flags, setting, openHours, open, goal };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMCLabor;
})(typeof window !== "undefined" ? window : globalThis);
