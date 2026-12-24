<!-- gstack:begin team-init hash:3086764f586cdc19d12b48a8ec7410d86d31e96f -->
## gstack (recommended)

This project uses [gstack](https://github.com/garrytan/gstack) for AI-assisted workflows.
Install it for the best experience:

```bash
git clone --depth 1 https://github.com/garrytan/gstack.git ~/.claude/skills/gstack
cd ~/.claude/skills/gstack && ./setup --team
```

Default install includes the Core-10 skills (such as /review, /qa, and /gstack-ship); your AI coding tool lists installed skills automatically.
If the optional browser pack is installed (`./setup --pack browser`), use /browse for web browsing (Aside first, the bundled gstack browser as fallback). Use ~/.claude/skills/gstack/... for gstack file paths.
<!-- gstack:end team-init -->

Cloud sessions (claude.ai/code) install gstack automatically through the `SessionStart` hook in `.claude/settings.json` (`.claude/hooks/install-gstack.sh`). Local machines install it once with the two commands above.

## Project

LeadMi is plain static files with no build step: `index.html` (app shell, sign-in, People tab), `settings.js` (the Settings window), `labor.js` (Labor tab and CSV import), `staffing.js` (Staffing / Bench tab) and `sales.js` (sales history import), `cstore.js` (C-stores and their people), `saleswhen.js` (the week the Sales tab shows, and its back and forward buttons), `cstore-sales.js` (C-store traffic, in transactions, on the tab that reads Traffic at C-stores), `cstore-labor.js` (C-store hours from transactions by hour, tuned in Settings), `csplan.js` (each C-store's coverage grid from the stores' labor modules, with punches beside it), `comments.js` (comments on people, both divisions), `gmview.js` (the one page a C-store GM sees), `uploads.js` (upload schedule), `clockin.js` (salaried managers not clocking in), `floaters.js` (people who work at more than one store), `csteam.js` (the same for C-stores: floaters, managers not clocking in, usual shifts), `autofill.js` (clock times that look auto-filled), `habits.js` (clock-in badge: good, fair or poor per store), `dmcard.js` (what a District Manager's, Director's and the company's card say), `cardsort.js` (click a number on a store card to sort a District Manager's stores by it), `turnover.js` (turnover badge per store), `shifts.js` (days and nights: hire counts by shift, experience on one shift), `shiftlead.js` (hours and shifts with no GM, AGM or shift manager on the clock), `versions.js` (the slideshow of past versions, for itsupport@ only; its words and pictures live in Firestore `versions`, never in this public repo), `zips.js` (ZIP centers for the "closer to another store" flag). The server pieces are `api/leadmi-login.js` (emailed sign-in codes) and `api/weather.js` (NOAA forecast for `cstore-forecast.js`, the C-store 7-day forecast), deployed by the Vercel project `dpm-leadmi`; their tests run with `node --test tests/leadmi-login.test.js tests/cstore-forecast.test.js`. `firestore.rules` limits each person to their own stores using the claims that function signs; a change to what the app reads usually needs a matching rule and a run of `tests/firestore.rules.test.js`. Data lives in Firestore project `dpm-trainmi`; see README.md. With every change, bump the `?v=` stamp of each changed script and set `LEADMI_VERSION` at the bottom of `index.html` to the number of the pull request that ships the change (the badge in the corner shows it, so v58 means PR 58). The badge only goes up: before merging, merge main into the branch, and if main's `LEADMI_VERSION` is already at or above your PR's number, close the PR and open the same branch as a new PR, then set the badge to that new number. The Version badge check (`.github/workflows/version-badge.yml`) fails a PR whose badge isn't its own number or isn't above main's. Never commit payroll, punch or employee data.
