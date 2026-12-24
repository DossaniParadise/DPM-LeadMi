/* LeadMi: what a District Manager's card says, for Burger Kings and C-stores alike. A few short rows in the same order on every card, so
   cards can be compared at a glance, and only what needs action. What's fine is left out; opening the District Manager shows all of it.
     Hire        shift managers and team members to hire
     Open seats  GM and AGM seats nobody holds
     No punches  GMs and AGMs who aren't clocking in (clockin.js)
     Clock-ins   stores with poor clock-ins (habits.js)
     Turnover    when their stores lose clearly more people than usual (turnover.js), people at risk of leaving
     Shifts      shifts with no leader (LMShiftLead.group, when it's loaded), stores with experience mostly on one shift (shifts.js)
     Hours       hours worked against BK Ideal
   Good news and ideas (ready to move up, consider promoting, closer to home) are one quiet line at the bottom.
   A piece is { text, tone, tip }: tone "bad" or "warn" needs action, anything else shows only on the opened District Manager. */
(function (root) {
  "use strict";
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ORDER = [["hire", "Hire"], ["seats", "Open seats"], ["out", "No punches"], ["clock", "Clock-ins"], ["turn", "Turnover"], ["shifts", "Shifts"], ["hours", "Hours"]];
  const needs = p => p.tone === "bad" || p.tone === "warn";
  const piece = p => `<span class="dmc-p ${needs(p) ? p.tone : p.tone === "ok" ? "ok" : ""}"${p.tip ? ` tabindex="0" data-tip="${esc(p.tip)}"` : ""}>${esc(p.text)}</span>`;
  // rows: { hire: [pieces], ... }, empty places allowed. ideas: pieces for the bottom line. open: the District Manager is opened, so show everything.
  function html(rows, ideas, open) {
    const pick = L => (L || []).filter(p => p && (open || needs(p)));
    const R = ORDER.map(([k, label]) => [label, pick(rows[k])]).filter(r => r[1].length), any = Object.values(rows).some(L => (L || []).some(Boolean)), I = (ideas || []).filter(Boolean);
    if (!any && !I.length) return "";
    return `<div class="dmc${open ? " open" : ""}">${R.map(([label, L]) => `<div class="dmc-r"><span class="dmc-l">${label}</span><span class="dmc-v">${L.map(piece).join("")}</span></div>`).join("") || (any ? `<div class="dmc-ok">✓ Nothing needs action</div>` : "")}
      ${I.length ? `<div class="dmc-i">${I.map(piece).join("")}</div>` : ""}</div>`;
  }
  // one green line, for a card with nothing to list
  const fine = (text, tip, open) => `<div class="dmc${open ? " open" : ""}"><div class="dmc-ok"><span tabindex="0" data-tip="${esc(tip)}">✓ ${esc(text)}</span></div></div>`;
  // The rows every kind of store has. n: a District Manager from org.js whose stores are all one kind; uneven(num): shifts.js's result for a store, or null.
  function shared(n, uneven) {
    const T = root.LMTurnover, H = root.LMHabits, X = root.LMShift, S = root.LMShiftLead;
    return { clock: [H ? H.group(n) : null], turn: [T ? T.group(n) : null], shifts: [S ? S.group(n) : null, X ? X.group(n, uneven) : null] };
  }
  if (root.document) {
    const st = root.document.createElement("style");
    st.textContent = `.dmc{margin-top:8px;font-size:.78rem;line-height:1.35}
      .dmc-r{display:grid;grid-template-columns:72px minmax(0,1fr);gap:8px;padding:3px 0;align-items:baseline} .dmc-l{color:var(--muted,#64748b)}
      /* what doesn't fit goes to the next line whole. Every piece starts with a dot, and the one at the start of a line is clipped off */
      .dmc-v,.dmc-i{display:flex;flex-wrap:wrap;margin-left:-13px;clip-path:inset(-4px -4px -4px 13px)}
      .dmc-p{cursor:help;position:relative;padding-left:13px} .dmc-p::before{content:"·";position:absolute;left:5px;color:var(--muted,#64748b);font-weight:400}
      .dmc-v .dmc-p{font-weight:700;color:var(--ink,#1f2937)} .dmc-v .dmc-p.bad{color:var(--bad,#b91c1c)} .dmc-v .dmc-p.warn{color:var(--warn,#b45309)} .dmc-v .dmc-p.ok{color:var(--ok,#15803d)}
      .dmc-i{margin-top:4px;padding-top:6px;border-top:1px solid var(--line,#dee1e8);color:var(--muted,#64748b);font-size:.74rem} .dmc-ok{color:var(--ok,#15803d);font-weight:700;padding:3px 0}
      .dmc.open{text-align:left;flex:1 1 100%;font-size:.84rem} .dmc.open .dmc-r{grid-template-columns:84px minmax(0,1fr)}`;
    root.document.head.appendChild(st);
  }
  root.LMDmCard = { html, fine, shared };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMDmCard;
})(typeof window !== "undefined" ? window : globalThis);
