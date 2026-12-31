/* LeadMi: what a District Manager's, a Director's and the company's card say. Every card has the same lines in the same order, and every line says
   good, medium or poor, so cards can be compared at a glance. What's behind the word is next to it, and the stores (or District Managers) are on hover.
     Hire        shift managers and team members to hire        medium: anyone. poor: 3 or more a store, on average
     Open seats  GM and AGM seats nobody holds                  by stores
     Manager punches  salaried GMs and AGMs who aren't clocking in (clockin.js, csteam.js)   by stores
     Team punches     stores where shifts aren't really clocked, managers' shifts too (habits.js)   by stores; medium too when some are only fair
     Turnover    people who left (turnover.js)                  against the average for the same kind of store over the same period (turnover.js, LIMIT)
     Shifts      stores with no manager on some shifts (shiftlead.js)   by stores; medium too when experience is mostly on one shift (Burger King, shifts.js)
     Hours       hours worked against BK Ideal                  good is the green range (org.js, LMTone); medium is up to 5 points past it
     Shift managers   how many there are against the goal (Burger King, on Bench Plan). It has no good, medium or poor
   By stores: none is good, some is medium, and 2 or more stores that are at least a quarter of them is poor.
   C-stores have no hiring goals, seats or BK Ideal, so their cards have Manager punches (on Bench Plan), Team punches, Turnover and Shifts.
   Ideas (ready to move up, consider promoting, closer to home) are one quiet line at the bottom of a District Manager's card.
   A line is { grade: "good" | "medium" | "poor", note, why, tip, v }, or null when there's nothing to judge yet. Each is a badge that sorts the cards (cardsort.js),
   worst first: by the word, then by v, the number behind it. why ("Poor: 2 of 8 stores have ...") goes on top of the hover. Hovers say what's wrong and
   where, not how the word is worked out: that's here and in README.md. */
(function (root) {
  "use strict";
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ORDER = [["hire", "Hire"], ["seats", "Open seats"], ["out", "Manager punches"], ["clock", "Team punches"], ["turn", "Turnover"], ["shifts", "Shifts"], ["hours", "Hours"], ["staff", "Shift managers"]];
  const RANK = { clock: "habit", turn: "turnover", shifts: "nolead", hours: "ideal", staff: "shift" };   // what store cards call the same number, so a District Manager's line sorts their stores
  const TONE = { good: "ok", medium: "warn", poor: "bad" }, SHORT = 3;
  const byStores = (hits, of) => !hits ? "good" : hits >= 2 && hits / of >= 0.25 ? "poor" : "medium";
  // The top of a line's hover: its word, how many stores and what's wrong there. The stores are listed right under it. what: "an open GM or AGM seat"
  const why = (hits, of, what) => hits ? `${{ medium: "Medium", poor: "Poor" }[byStores(hits, of)]}: ${hits} of ${of} stores ${hits === 1 ? "has" : "have"} ${what}.` : "";
  const byHire = (people, stores) => !people ? "good" : people / stores >= SHORT ? "poor" : "medium";
  const tipped = (cls, text, tip) => `<span class="${cls}"${tip ? ` tabindex="0" data-tip="${esc(tip)}"` : ""}>${text}</span>`;
  const value = x => x.grade ? ["good", "medium", "poor"].indexOf(x.grade) * 1e6 + (x.v || 0) : x.v;
  const line = (k, x) => x ? `<span class="pill ${x.grade ? TONE[x.grade] : "na"}" role="button" tabindex="0"${x.v == null && !x.grade ? "" : ` data-rank="${RANK[k] || k}" data-rankv="${value(x)}"`}${k === "staff" ? " data-low" : k === "hours" ? " data-abs" : ""}${x.why || x.tip ? ` data-tip="${esc([x.why, x.tip].filter(Boolean).join("\n"))}"` : ""}>${x.grade ? `<b>${x.grade[0].toUpperCase() + x.grade.slice(1)}</b> ` : ""}${esc(x.note || "")}</span>` : "";
  const row = (label, body, wide) => `<div class="dmc-r${wide ? " wide" : ""}"><span class="dmc-l">${label}</span><span class="dmc-v">${body || "No data yet"}</span></div>`;
  /* A store's card, on any tab: [[label, badge HTML]], one badge to a line. A line with nothing to say stays, so every line is in the same spot on every card.
     cls "far": a narrower column of labels (the C-store Traffic cards) */
  const lines = (L, cls) => `<div class="dmc${cls ? " " + cls : ""}">${L.map(([label, body]) => row(label, body && body.replace(/>(Good|Fair|Poor)</, "><b>$1</b><"))).join("")}</div>`;
  // a store card's badge. k, v: what cardsort.js sorts by
  const badge = (text, tone, tip, k, v) => `<span class="pill ${tone} tmtip" tabindex="0"${k ? ` data-rank="${k}" data-rankv="${v}"` : ""}${tip ? ` data-tip="${esc(tip)}"` : ""}>${text}</span>`;
  // rows: { hire: line, ... }: every key given is a line on the card. ideas: [{ text, tip }] for the bottom, empty places allowed. open: the opened card, a little bigger.
  function html(rows, ideas, open) {
    const I = (ideas || []).filter(Boolean);
    return `<div class="dmc${open ? " open" : ""}">${ORDER.filter(([k]) => k in rows).map(([k, label]) => row(label, line(k, rows[k]), k === "staff")).join("")}
      ${I.length ? `<div class="dmc-i">${I.map(p => tipped("dmc-p", esc(p.text), p.tip)).join("")}</div>` : ""}</div>`;
  }
  // The lines every kind of store has. n: a node from org.js; uneven(num): shifts.js's result for a Burger King, or null. Left out for C-stores.
  function shared(n, uneven) {
    const T = root.LMTurnover, H = root.LMHabits, S = root.LMShiftLead, lead = S ? S.group(n) : null, un = uneven && root.LMShift ? root.LMShift.group(n, uneven) : null;
    // Stores with no manager on set the word. Uneven crews come after any of them: they make a line with none medium, and otherwise only get a list of their own.
    const crews = un && `${un.v} store${un.v === 1 ? " has" : "s have"} ${un.what}.`;
    const shifts = !lead || !un ? lead : lead.grade === "good" ? { grade: "medium", note: un.note, v: -1 / un.v, why: `Medium: ${crews}`, tip: un.tip }
      : Object.assign({}, lead, { tip: `${lead.tip}\nNot part of the grade: ${crews}\n${un.tip}` });
    return { clock: H ? H.group(n) : null, turn: T ? T.group(n) : null, shifts };
  }
  if (root.document) {
    const st = root.document.createElement("style");
    st.textContent = `.dmc{margin-top:8px;font-size:.78rem;line-height:1.35}
      .dmc-r{display:grid;grid-template-columns:106px minmax(0,1fr);gap:4px;padding:2px 0;min-height:23px;box-sizing:border-box;align-items:center;position:relative} .dmc-r.wide{grid-template-columns:auto minmax(0,1fr)} .dmc-l{white-space:nowrap;color:var(--muted,#64748b)}
      .leaf:has(.dmc:not(.far)){min-width:min(288px,100%)}   /* room for the longest badge beside the longest label */
      /* what doesn't fit goes to the next line whole. Every piece starts with a dot, and the one at the start of a line is clipped off */
      .dmc-i{display:flex;flex-wrap:wrap;margin-left:-13px;clip-path:inset(-4px -4px -4px 13px)}
      .dmc-p[data-tip]{cursor:help} .dmc-i .dmc-p{position:relative;padding-left:13px} .dmc-i .dmc-p::before{content:"·";position:absolute;left:5px;color:var(--muted,#64748b);font-weight:400}
      .dmc-v{color:var(--muted,#64748b)} .dmc-v .pill{display:inline-block;font-weight:500;text-decoration:none} .dmc-v .pill b{font-weight:800}
      .dmc.far .dmc-r{grid-template-columns:86px minmax(0,1fr)} .dmc-v .stf-gap{font-size:.64rem}
      .dmc-i{margin-top:4px;padding-top:6px;border-top:1px solid var(--line,#dee1e8);color:var(--muted,#64748b);font-size:.74rem}
      .dmc.open{text-align:left;flex:1 1 100%;font-size:.84rem} .dmc.open .dmc-r:not(.wide){grid-template-columns:114px minmax(0,1fr)} .dmc.open .pill{font-size:.76rem}
      @media (max-width:760px){.dmc-v .pill{white-space:normal}}`;
    root.document.head.appendChild(st);
  }
  root.LMDmCard = { html, lines, badge, shared, byStores, byHire, why };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMDmCard;
})(typeof window !== "undefined" ? window : globalThis);
