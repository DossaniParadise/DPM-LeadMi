/* LeadMi: what a District Manager's, a Director's and the company's card say. Every card has the same lines in the same order, and every line says
   good, medium or poor, so cards can be compared at a glance. What's behind the word is next to it, and the stores (or District Managers) are on hover.
     Hire        shift managers and team members to hire        medium: anyone. poor: 3 or more a store, on average
     Open seats  GM and AGM seats nobody holds                  by stores
     No punches  GMs and AGMs who aren't clocking in (clockin.js, csteam.js)   by stores
     Clock-ins   stores with poor clock-ins (habits.js)         by stores; medium too when some are only fair
     Turnover    people who left (turnover.js)                  against the average for the same kind of store: good is clearly fewer, poor clearly more
     Shifts      stores with no manager on some shifts (shiftlead.js)   by stores; medium too when experience is mostly on one shift (Burger King, shifts.js)
     Hours       hours worked against BK Ideal                  good is the green range (org.js, LMTone); medium is up to 5 points past it
   By stores: none is good, some is medium, and 2 or more stores that are at least a quarter of them is poor.
   C-stores have no hiring goals, seats or BK Ideal, so their cards have No punches (on Bench Plan), Clock-ins, Turnover and Shifts.
   Ideas (ready to move up, consider promoting, closer to home) are one quiet line at the bottom of a District Manager's card.
   A line is { grade: "good" | "medium" | "poor", note, tip }, or null when there's nothing to judge yet. */
(function (root) {
  "use strict";
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ORDER = [["hire", "Hire"], ["seats", "Open seats"], ["out", "No punches"], ["clock", "Clock-ins"], ["turn", "Turnover"], ["shifts", "Shifts"], ["hours", "Hours"]];
  const TONE = { good: "ok", medium: "warn", poor: "bad" }, SHORT = 3, RULE = "Poor is 2 or more stores that are at least a quarter of them.";
  const byStores = (hits, of) => !hits ? "good" : hits >= 2 && hits / of >= 0.25 ? "poor" : "medium";
  const byHire = (people, stores) => !people ? "good" : people / stores >= SHORT ? "poor" : "medium";
  const tipped = (cls, text, tip) => `<span class="${cls}"${tip ? ` tabindex="0" data-tip="${esc(tip)}"` : ""}>${text}</span>`;
  const line = x => x ? tipped("dmc-p", `<b class="${TONE[x.grade]}">${x.grade[0].toUpperCase() + x.grade.slice(1)}</b>${x.note ? ` ${esc(x.note)}` : ""}`, x.tip) : tipped("dmc-p", "No data yet");
  // rows: { hire: line, ... }: every key given is a line on the card. ideas: [{ text, tip }] for the bottom, empty places allowed. open: the opened card, a little bigger.
  function html(rows, ideas, open) {
    const I = (ideas || []).filter(Boolean);
    return `<div class="dmc${open ? " open" : ""}">${ORDER.filter(([k]) => k in rows).map(([k, label]) => `<div class="dmc-r"><span class="dmc-l">${label}</span><span class="dmc-v">${line(rows[k])}</span></div>`).join("")}
      ${I.length ? `<div class="dmc-i">${I.map(p => tipped("dmc-p", esc(p.text), p.tip)).join("")}</div>` : ""}</div>`;
  }
  // The lines every kind of store has. n: a node from org.js; uneven(num): shifts.js's result for a Burger King, or null. Left out for C-stores.
  function shared(n, uneven) {
    const T = root.LMTurnover, H = root.LMHabits, S = root.LMShiftLead, lead = S ? S.group(n) : null, un = uneven && root.LMShift ? root.LMShift.group(n, uneven) : null;
    const shifts = lead && un ? { grade: lead.grade === "good" ? "medium" : lead.grade, note: lead.grade === "good" ? un.note : lead.note, tip: (lead.grade === "good" ? "" : lead.tip + "\n") + un.tip } : lead;
    return { clock: H ? H.group(n) : null, turn: T ? T.group(n) : null, shifts };
  }
  if (root.document) {
    const st = root.document.createElement("style");
    st.textContent = `.dmc{margin-top:8px;font-size:.78rem;line-height:1.35}
      .dmc-r{display:grid;grid-template-columns:72px minmax(0,1fr);gap:8px;padding:3px 0;align-items:baseline} .dmc-l{color:var(--muted,#64748b)}
      /* what doesn't fit goes to the next line whole. Every piece starts with a dot, and the one at the start of a line is clipped off */
      .dmc-i{display:flex;flex-wrap:wrap;margin-left:-13px;clip-path:inset(-4px -4px -4px 13px)}
      .dmc-p[data-tip]{cursor:help} .dmc-i .dmc-p{position:relative;padding-left:13px} .dmc-i .dmc-p::before{content:"·";position:absolute;left:5px;color:var(--muted,#64748b);font-weight:400}
      .dmc-v{color:var(--muted,#64748b)} .dmc-v b.bad{color:var(--bad,#b91c1c)} .dmc-v b.warn{color:var(--warn,#b45309)} .dmc-v b.ok{color:var(--ok,#15803d)}
      .dmc-i{margin-top:4px;padding-top:6px;border-top:1px solid var(--line,#dee1e8);color:var(--muted,#64748b);font-size:.74rem}
      .dmc.open{text-align:left;flex:1 1 100%;font-size:.84rem} .dmc.open .dmc-r{grid-template-columns:84px minmax(0,1fr)}`;
    root.document.head.appendChild(st);
  }
  root.LMDmCard = { html, shared, byStores, byHire, RULE };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMDmCard;
})(typeof window !== "undefined" ? window : globalThis);
