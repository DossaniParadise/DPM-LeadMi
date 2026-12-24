/* LeadMi: what a store's own GM sees. One short page and no tabs, for C-store GMs; a Burger King GM still gets the tabs.
   It has only what a GM can act on today:
     Next 7 days     expected transactions and weather (cstore-forecast.js), without suggested hours
     Fix in Paycom   punches from the last 30 days with a clock-in or clock-out missing
     Your team       who works there, by job, and how long they've been with us
     Last week       transactions, inside sales and money orders sold, against the same week last year
     Turnover        how many people left, and the average for our C-stores
   Left to District Managers, Directors and admins: the clock-in badge, auto-filled times, shifts without a manager, experience by shift,
   Coverage, the sales charts and weekly table. firestore.rules also keeps the punches and turnover records from a store's login.
   To give Burger King GMs a page like this, add their kind to KINDS and a page for it: on() is the only switch the rest of the app asks. */
(function (root) {
  "use strict";
  const KINDS = { cs: true, bk: false };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const session = () => { try { return typeof SESSION !== "undefined" ? SESSION : null; } catch (e) { return null; } };
  const kindOf = S => /^store_[A-Z]/.test(S.refId || "") ? "cs" : "bk";   // C-stores go by a code (PQS05), Burger Kings by a number
  // S: whose view. Left out, the one on screen, so an admin's "View as" shows the same page.
  function on(S) { S = S || session(); return !!S && S.role === "manager" && KINDS[kindOf(S)]; }

  const nf = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
  const nice = s => root.cleanName ? root.cleanName(s) : String(s || "").trim();
  function since(iso, now) {
    const t = iso ? Date.parse(iso + "T00:00:00") : NaN; if (isNaN(t)) return "";
    const mo = Math.floor(Math.max(0, ((now || Date.now()) - t) / (864e5 * 30.44)));
    return mo < 1 ? "New" : mo < 12 ? `${mo} month${mo === 1 ? "" : "s"}` : `${Math.floor(mo / 12)} year${mo < 24 ? "" : "s"}`;
  }
  const part = (title, body) => `<section class="gmv-s"><h4>${title}</h4>${body}</section>`, sub = t => `<div class="gmv-n">${t}</div>`;

  /* ---------- the parts ---------- */
  // jobs: [{ job, list }] from cstore.js. With nobody in the HR report yet, FindMi's managers.
  function team(jobs, managers) {
    const n = jobs.reduce((t, j) => t + j.list.length, 0), row = (name, right) => `<li><span>${esc(nice(name))}</span><span class="gmv-n">${esc(right)}</span></li>`;
    if (!n) return part("Your team", managers.length ? `<ul>${managers.map(m => row(m.name, m.title)).join("")}</ul>` : sub("Nobody is listed yet."));
    const order = L => L.slice().sort((a, b) => String(a.f).localeCompare(b.f) || String(a.l).localeCompare(b.l));
    return part(`Your team: ${n} ${n === 1 ? "person" : "people"}`, `<div class="gmv-team">${jobs.map(j => `<div><b>${esc(j.job)}${/manager|member/i.test(j.job) && j.list.length > 1 ? "s" : ""}</b><ul>${order(j.list).map(p => row(p.f + " " + p.l, since(p.n))).join("")}</ul></div>`).join("")}</div>`);
  }
  // F: { to, open } from turnover.js, or null
  function fix(F) {
    if (!F) return part("Fix in Paycom", sub("No clock times loaded yet."));
    if (!F.open.length) return part("Fix in Paycom", `<div class="gmv-ok">✓ No missing clock times</div>`);
    const shown = F.open.slice(0, 8), li = x => `<li><span><b>${esc(x.name)}</b>, ${esc(x.when)}</span><span class="gmv-n">${esc(x.what)}</span></li>`;
    return part(`Fix in Paycom: ${F.open.length} missing clock time${F.open.length === 1 ? "" : "s"}`,
      `<ul>${shown.map(li).join("")}</ul>${F.open.length > shown.length ? `<details><summary>Show ${F.open.length - shown.length} more</summary><ul>${F.open.slice(8).map(li).join("")}</ul></details>` : ""}${sub("These hours aren't counted until they're fixed. They clear here with the next punch upload.")}`);
  }
  // F.turnover: { left, avg, days, rate, quick, from, to } from turnover.js. F.pace: our C-stores' average share leaving in a day
  function turnover(F) {
    const s = F && F.turnover; if (!s) return part("Turnover", sub("Not enough punches yet to say."));
    const pct = v => Math.round(v * 100) + "%", wks = Math.round(s.days / 7);
    return part("Turnover", `<div class="gmv-week"><div><span class="gmv-n">${wks >= 52 ? "The past year" : `Over ${wks} weeks`}</span><strong>${pct(s.rate)}</strong>${sub(`${s.left} hourly ${s.left === 1 ? "person" : "people"} left, of about ${Math.round(s.avg)}${s.quick ? `. ${s.quick} left within a month of starting` : ""}`)}${F.pace ? sub(`Average for our C-stores: ${pct(F.pace * s.days)}`) : ""}</div></div>`);
  }
  const change = v => { if (v == null) return ""; const p = Math.round(v * 100); return p ? `${Math.abs(p)}% ${p > 0 ? "more" : "less"} than the same week last year` : "Level with the same week last year"; };
  // t: the week, as cstore-sales.js adds it up; label: its dates. A week with a missing day shows no total, since it would only look low.
  // Few money orders a year ago make a wild percent, so the count is given instead (as on the Sales tab).
  const orders = t => !t.mcompared ? "" : t.mwas >= 20 ? change(t.mnow / t.mwas - 1) : `${nf.format(t.mwas)} the same week last year`;
  function week(t, label) {
    const one = (name, v, ch) => `<div><span class="gmv-n">${name}</span><strong>${v}</strong>${ch ? sub(ch) : ""}</div>`;
    const L = t ? [t.t > 0 && !t.tgaps ? one("Transactions", nf.format(t.t), change(t.tvs)) : "", t.n && !t.gaps ? one("Inside sales", "$" + nf.format(t.i), change(t.vs)) : "", t.n && !t.gaps && !t.nom ? one("Money orders sold", nf.format(t.mc), orders(t)) : ""].filter(Boolean) : [];
    return part(`Last week${label ? `, ${esc(label)}` : ""}`, L.length ? `<div class="gmv-week">${L.join("")}</div>` : sub("Last week's sales aren't all in yet."));
  }

  /* ---------- the page ---------- */
  function css() {
    if (!root.document || document.getElementById("gmvCss")) return; const s = document.createElement("style"); s.id = "gmvCss";
    s.textContent = `.gmv{padding:18px 20px;display:grid;gap:22px}.gmv h3{margin:0;color:var(--navy);font-size:1.25rem}.gmv h4{margin:0 0 8px;color:var(--navy);font-size:1rem}.gmv-n{color:var(--muted);font-size:.84rem}.gmv-ok{color:var(--ok);font-weight:700}
      .gmv ul{list-style:none;margin:0;padding:0}.gmv li{display:flex;flex-wrap:wrap;justify-content:space-between;gap:0 14px;padding:7px 0;border-top:1px solid var(--line)}.gmv summary{cursor:pointer;padding:8px 0;font-weight:700}
      .gmv-two{display:grid;grid-template-columns:1fr 1fr;gap:22px 32px;align-items:start}.gmv-col{display:grid;gap:22px}.gmv-week{display:flex;flex-wrap:wrap;gap:14px 36px}.gmv-week strong{display:block;font-size:1.6rem;color:var(--navy);font-variant-numeric:tabular-nums}
      .gmv-team{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:18px 32px;align-items:start}.gmv .csf{margin:0}.gmv .csf-c .s{display:none}.gmv .csf-t{font-size:1rem;color:var(--navy)}
      @media(max-width:700px){.gmv{padding:14px}.gmv-two{grid-template-columns:1fr}}`;
    document.head.appendChild(s);
  }
  function page(r, jobs) {
    css();
    return `<div class="stf-panel accent gmv"><div><h3>${esc(r.name)}</h3>${r.dm ? sub("District Manager: " + esc(r.dm)) : ""}</div>
      ${root.LMCForecast ? root.LMCForecast.slot(r.code, true) : ""}
      <div class="gmv-two"><div data-gmfix="${esc(r.code)}">${part("Fix in Paycom", sub("Loading…"))}</div><div class="gmv-col"><div data-gmweek="${esc(r.code)}">${part("Last week", sub("Loading…"))}</div>
      <div data-gmturn="${esc(r.code)}">${part("Turnover", sub("Loading…"))}</div></div></div>
      ${team(jobs, r.managers)}</div>`;
  }
  async function lastWeek(code) {
    const X = root.LMCSales, to = (await X.index()).to; if (!to) return week(null);
    const mon = X.lastWeek(to), end = new Date(Date.parse(mon) + 6 * 864e5).toISOString().slice(0, 10), was = X.lastYear(mon);
    const D = await X.load([code], [mon, end, was, X.lastYear(end)].map(d => d.slice(0, 4))), f = d => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    return week(X.together(D, [code], mon, 7, await X.weekCounts([code])), `${f(mon)} to ${f(end)}`);
  }
  // org.js calls this once the page is on screen
  function fill(el) {
    const put = (key, job, title) => el.querySelectorAll(`[data-${key}]`).forEach(s => job(s.getAttribute("data-" + key)).then(h => { s.innerHTML = h; })
      .catch(e => { console.warn("GM page", e); s.innerHTML = part(title, sub("Couldn't load this. Reload to try again.")); }));
    put("gmfix", async c => fix(await root.LMTurnover.fixes(c)), "Fix in Paycom"); put("gmweek", lastWeek, "Last week"); put("gmturn", async c => turnover(await root.LMTurnover.fixes(c)), "Turnover");
  }
  if (root.addEventListener) root.addEventListener("leadmi-cs-sales", () => fill(document));
  root.LMGm = { on, page, fill, team, fix, week, turnover, since };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMGm;
})(typeof window !== "undefined" ? window : globalThis);
